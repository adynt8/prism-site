# prism-site

The Pillar website: the front page, the guide to making themes and plugins,
and the API page. Plain HTML and one stylesheet, no build step.

It's served with GitHub Pages from the root of `main`
(Settings → Pages → Deploy from a branch → `main`, `/ (root)`).

To look at it locally, open `index.html` in a browser.

When a named part is added to Pillar's dictionary (`src/targets.ts` in
`adynt8/prism`), add it to the list in `api.html` too.

`account.html` (with `account.js` and `account.css`) is the account page:
sign in with Discord and change the Pillar settings saved to your account.
`signed-in.html` is where sign-in lands; it finishes a sign-in started on the
site, or shows the one-time code for one started in the app.

`review.html` (with `review.js`) is the reviewer's queue for themes sent in
from accounts. The backend only answers reviewer accounts there.

`install.html` (with `patcher.js`) adds Pillar to someone's own decrypted
Discord IPA inside their browser; the file is never uploaded. It does the
same steps as `tools/prism-patch.py` in `adynt8/prism-loader`, and
`test/crosscheck.py` checks the two against each other on real Mach-O files:

    python3 test/crosscheck.py ../prism-loader

The dylib it adds is fetched from the `dist` branch of `prism-loader`, where
that repository's CI publishes each build.
