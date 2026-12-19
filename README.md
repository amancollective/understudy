<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="assets/brand/understudy-logo-on-light.svg">
    <img src="assets/brand/understudy-logo.svg" alt="Understudy" width="320">
  </picture>
</p>

<p align="center"><b>Sell AI website assistants to your clients, under your own brand.</b><br>One install runs an assistant for every client, trained on their own pages. Your logo is on the dashboard, the client logins and the lead emails. You host it, with your own Claude API key.</p>

<p align="center">
  <a href="#install-it"><b>Install it</b></a> ·
  <a href="https://amancollective.github.io/understudy/demo/">See the demo</a> ·
  <a href="#keeping-clients-and-visitors-safe">Keeping clients and visitors safe</a> ·
  <a href="https://amancollective.github.io/understudy/">Website</a>
</p>

![The Understudy dashboard under an example agency's brand: the client list, one client's conversations, and the chat window as it looks on their website.](docs/example.png)

## What it does

Your clients keep asking for "one of those AI chat things" on their site. Building one per client takes hours you can't bill for. Understudy gives your agency one dashboard to make them all, the same three steps each time: add the client, read their website, paste one line on their site.

- **Your brand on everything.** Your agency's name, logo and colour on the dashboard, client logins and lead emails. Nothing a visitor or client sees says Understudy.
- **Trained on each client's content.** It reads the client's public web pages, and you can paste in price lists, opening hours or anything the site doesn't say.
- **Honest answers.** The assistant answers only from that client's pages and your notes, and says when it doesn't know instead of guessing prices or promises.
- **Leads, straight to the client.** When a visitor wants a quote or a call back, the assistant takes their name, phone or email and what they need, and emails it to the client.
- **Client logins and reports.** Each client can sign in to see their own conversations, leads and weekly numbers. They can't see anyone else's.
- **One line to install.** It works on any website, including WordPress, Squarespace, Wix, Webflow and Shopify, wherever you can add a line of code.

[See it on an example plumber's website](https://amancollective.github.io/understudy/demo/). The demo picks answers with a simple search, with no AI, so it works without a key.

## How it works

1. **Add your brand.** Click **Your branding** and add your agency's name, logo and colour.
2. **Add a client.** Click **Add client**, enter their name and website, and the email address that should get their leads.
3. **Teach it.** On **What it knows**, click **Read the website**. Understudy reads up to 100 public pages, the way a visitor would. Add anything else with **Add text**.
4. **Try it.** Click **Try the chat** and ask what their customers ask.
5. **Install it.** Copy the line from **Install** and paste it on their site, just before `</body>`, or in the site builder's "custom code" box. A chat button appears in the corner.
6. **Give them a login,** if you like, from **Client login**. Then bill them your monthly price.

When the client's website changes, click **Read the website** again. It replaces the old pages.

## Install it

You run **one copy** of Understudy for all your clients. You need:

- **A Claude API key** from [console.anthropic.com](https://console.anthropic.com). Every client's assistant uses it, so you pay Anthropic for what your clients' visitors use. Set a daily message limit per client (under **Edit**, **More settings**) to cap what each one can cost.
- **A server that's always on,** with HTTPS, because visitors chat at any hour. A small one is plenty.

Pick one way:

### On Render

1. Fork this repository on GitHub.
2. In [Render](https://render.com), click **New**, then **Blueprint**, and pick your fork. Render reads `render.yaml` and sets everything up, with a disk for your data. The disk needs a paid plan; on the free plan everything would be lost each time the app restarts.
3. Render asks for a few settings. Paste your Claude API key into `ANTHROPIC_API_KEY`. The rest are optional: `UNDERSTUDY_PUBLIC_URL` (see [Your own domain](#your-own-domain)) and the mail settings (see [Emailing leads](#emailing-leads)).
4. Open your app's address and sign in. The password is the `UNDERSTUDY_PASSWORD` value Render made for you, under **Environment**.

### With Docker

```bash
docker build -t understudy .
docker run -d -p 8080:8080 -v understudy-data:/data \
  -e ANTHROPIC_API_KEY=sk-ant-... \
  -e UNDERSTUDY_PASSWORD=choose-a-long-password \
  -e UNDERSTUDY_PUBLIC_URL=https://assistants.youragency.com \
  understudy
```

Put it behind HTTPS, for example with Caddy or your host's load balancer.

### On your own computer, to try it

You need [Node.js](https://nodejs.org) 22 or newer.

```bash
git clone https://github.com/amancollective/understudy.git
cd understudy
npm install
ANTHROPIC_API_KEY=sk-ant-... npm run dev    # open http://localhost:8080
```

Without `UNDERSTUDY_PASSWORD`, the dashboard opens without signing in, but only on the computer running it.

### Your own domain

Point a subdomain such as `assistants.youragency.com` at your server (on Render: **Settings**, **Custom Domains**), and set `UNDERSTUDY_PUBLIC_URL` to it. The install line, client sign-in links and lead emails then use your domain.

### Emailing leads

Leads always show in the dashboard. To email each new lead to the client too, add your mail provider's SMTP details. Most providers (Google Workspace, Microsoft 365, Postmark, Mailgun, Amazon SES and others) give you these:

| Setting | Example |
| --- | --- |
| `SMTP_HOST` | `smtp.postmarkapp.com` |
| `SMTP_PORT` | `587` (or `465`) |
| `SMTP_USER`, `SMTP_PASS` | your SMTP user name and password |
| `MAIL_FROM` | `leads@youragency.com` |

Emails come from your agency's name. When a visitor leaves an email address, replying to the lead email replies to them.

### Settings

| Setting | What it does |
| --- | --- |
| `ANTHROPIC_API_KEY` | Your Claude API key. Needed for assistants to answer. |
| `UNDERSTUDY_PASSWORD` | Your agency's dashboard password. Without it, the dashboard only opens on the computer running Understudy. |
| `UNDERSTUDY_PUBLIC_URL` | The address people reach it at, like `https://assistants.youragency.com`. |
| `UNDERSTUDY_MODEL` | The Claude model. `claude-opus-5-5` if not set. `claude-sonnet-5-5` costs less per message. |
| `UNDERSTUDY_KEEP_DAYS` | Days to keep conversations. 90 if not set. Weekly counts and leads are kept. |
| `UNDERSTUDY_DATA_DIR` | Where everything is kept. `./data` if not set. Back this folder up. |
| `UNDERSTUDY_TRUST_PROXY` | Set to `1` behind a proxy such as Render's, so Understudy sees each visitor's real address. |
| `UNDERSTUDY_SECRET` | Signs sign-in cookies. Made for you and kept in the data folder if not set. |
| `HOST`, `PORT` | Where to listen. `127.0.0.1:8080` if not set; use `HOST=0.0.0.0` on a server. |

## Keeping clients and visitors safe

- **Each client is kept apart.** A client's assistant only uses that client's pages, and a client's login only shows their own conversations and leads.
- **The chat window only opens on the client's own website** (and any other sites you add for them), so nobody can put a client's assistant on another site.
- **It reads public pages only.** It follows robots.txt, stays on the client's site, and never reaches private or internal addresses.
- **Limits on cost and abuse.** Each visitor can send 20 messages every 5 minutes, each chat is capped, and each client has a daily message limit you choose.
- **Visitors are told it's an AI.** The chat window says answers come from an AI assistant and can be wrong, and asks visitors not to share card numbers or passwords.
- **Old conversations are deleted** after 90 days, or the number you choose.

Your clients' visitors are talking to software you run, so you're responsible for it. Mention the assistant in each client's privacy policy, and check what your local rules say about keeping chat records.

## Limits

- **Text only.** It reads web pages and text you paste or upload as `.txt`, `.md` or `.csv`. For a PDF, copy its text and paste it in.
- **Pages that need JavaScript to show their words** may read as empty. Paste their text in instead.
- **One agency password.** Everyone in your agency signs in with the same password.
- **English first.** The assistant answers in the visitor's language, but the dashboard is in English.

## Making changes

```bash
npm install
npm test     # the tests use a pretend Claude and a pretend mail server, so they need no key
```

The server is `server.mjs`; the parts it uses are in `src/`; the dashboard, chat window and widget are in `site/`. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Want help?

Understudy is made by **Aman Dudeja**. If you'd like it set up for your agency, or assistants built for your clients, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Understudy is released under the [GNU Affero General Public License v3.0](LICENSE). You can use it, change it and run it for your agency and your clients for free, and charge your clients for the assistants. If you change Understudy itself and let other people use your changed version over a network, you must share your changes under the same licence. We chose AGPL so improvements to a tool that talks to the public on businesses' behalf stay open for everyone.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The example agency, businesses and people are made up. The Understudy name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
