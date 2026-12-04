import { fileURLToPath } from 'node:url';
import { assertSourceReady, messagesFor } from './site-build.mjs';
import { analyticsCard, copy } from './site-copy.mjs';
import { describeMessages, loadCatalogs } from './i18n.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = await assertSourceReady(root);
const messages = messagesFor(source);
switch (process.argv[2] || 'status') {
  case 'extract':
    console.log(JSON.stringify(Object.fromEntries(messages.map((key) => [key, ''])), null, 2));
    break;
  case 'context': {
    const contexts = [...Object.entries(source), ['build copy', analyticsCard + Object.values(copy).join('\n')]].flatMap(([page, html]) => describeMessages(html).map((entry) => ({ ...entry, page })));
    console.log(JSON.stringify([...new Map(contexts.map((entry) => [entry.source, entry])).values()], null, 2));
    break;
  }
  case 'status': {
    const catalogs = loadCatalogs(root, messages);
    console.log(`${Object.keys(catalogs).length} catalogs validated; ${messages.length} messages each; no missing or unused keys.`);
    break;
  }
  default:
    throw new Error('Usage: npm run i18n -- extract|context|status');
}
