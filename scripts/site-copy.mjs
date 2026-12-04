// Build-owned copy participates in the same extraction as the HTML templates.
export const analyticsCard = `  <section class="card" aria-labelledby="site-analytics-h"><small data-t>WEBSITE</small><h2 class="h3" id="site-analytics-h" data-t>This website, not the app</h2>
    <p data-t>The Voxloom website uses Vercel Web Analytics for aggregate page-view reports. Vercel's documentation says it does not use cookies, identifies visitors by a hash created from the incoming request that is automatically discarded after 24 hours, and collects the pages visited, referrer, approximate location, and browser, OS, and device type. The Voxloom app itself does not include this analytics script and sends nothing to this service.</p>
  </section>
`;
export const copy = {
  language: '<span data-t>Languages</span>',
  note: '<p class="locale-note" data-t>This website is translated; this does not add app interface or speech-recognition languages. The recommended speech models and dictation examples are English. Quoted app labels and the shared social image are in English.</p>',
  reference: '<span data-t>English reference</span>',
  image: '<span data-t>English social image: <span data-en>“Your voice. Any app. Zero cloud.”</span></span>',
  subject: '<span data-t>Voxloom for Mac</span>',
  homeMail: '<span data-t>Free, on-device dictation for Mac:</span>',
  guideMail: '<span data-t>Install Voxloom and try the sound check:</span>',
  added: '<span data-t>Added: </span>',
  unchanged: '<span data-t>Unchanged: </span>',
  removed: '<span data-t>Removed: </span>',
  disk: '<span data-t>On disk</span>',
};
