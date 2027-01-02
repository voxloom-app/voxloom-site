"""Conditional transitions for a single serialized production publisher."""
import subprocess
import time

from delivery import revision


def stable_record(state):
    if not isinstance(state, dict) or 'live' not in state:
        raise ValueError('Missing production route')
    stable = {key: state[key] for key in ('live', 'previous') if key in state}
    for value in stable.values():
        if value != 'origin':
            revision(value)
    return stable


def readback(store):
    """Retry an interrupted observation once, never initial acquisition."""
    try:
        return store.read()
    except (RuntimeError, OSError, subprocess.SubprocessError):
        # The route may have advanced between the two version checks.
        return store.read()


def restore(store, tag, stable):
    """Only a successful conditional write grants the next version."""
    try:
        return store.change(tag, stable)
    except Exception:
        # Retry once with the ORIGINAL tag. Identical stable bytes might be
        # an operator's rollback, not our lost reply. In either case, stop
        # rather than acquiring that writer's version for another trial.
        return store.change(tag, stable)


def cancel_pending(store, tag, stable, rev):
    # The pending record is not routable. Clearing it advances the store
    # version even if the old trial request has not reached the service yet.
    try:
        return restore(store, tag, stable)
    except Exception:
        # The matching trial may have won the race with that fence. There
        # can only be one such transition per unique publisher attempt.
        observed, state = readback(store)
        if (observed == tag or state.get('trial') != rev or 'until' not in state
                or state != dict(stable, trial=rev, until=state['until'])):
            raise
        return restore(store, observed, stable)


def recover(store):
    tag, state = store.read()
    stable = stable_record(state)
    extra = state.keys() - stable.keys()
    if extra == {'pending'}:
        tag = cancel_pending(store, tag, stable, revision(state['pending']))
    elif extra == {'trial', 'until'}:
        revision(state['trial'])
        tag = restore(store, tag, stable)
    elif extra:
        raise ValueError('Unknown production route')
    return tag, stable


def activate(store, tag, stable, rev, check):
    pending = store.change(tag, dict(stable, pending=rev))
    try:
        # A merge can arrive while the non-serving intent is being written.
        check()
        trial = dict(stable, trial=rev, until=int(time.time()) + 300)
        return store.change(pending, trial), trial
    except Exception:
        cancel_pending(store, pending, stable, rev)
        raise


def confirm(store, tag, stable, confirmed):
    try:
        return store.change(tag, confirmed)
    except Exception:
        # Fence the outstanding confirmation before relying on any read.
        # If it won, its unique release ID must match and the caller still
        # has to recheck main. Never undo a different operator decision.
        try:
            restore(store, tag, stable)
        except Exception:
            observed, state = readback(store)
            if observed != tag and state == confirmed:
                return observed
            raise
        raise
