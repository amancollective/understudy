# Contributing to Understudy

Thanks for helping. Understudy answers questions for real businesses, in front of their customers. Changes that keep answers grounded in the client's own pages, and keep each client's data apart, are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. Run `npm install` once to get the Claude SDK, its only dependency.

```bash
npm install     # once
npm run dev     # the dashboard at http://localhost:8080
npm test        # run the tests (they never call Claude)
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: the dashboard, sign-in, the chat widget and its API. |
| `src/store.js` | Your brand, clients, conversations and leads, kept as JSON files. |
| `src/knowledge.js` | Turns pages into searchable passages and finds the ones that answer a question. |
| `src/crawl.js` | Reads a client's website, politely, and never reaches private addresses. |
| `src/assistant.js` | Asks Claude for an answer from the passages, and spots when a visitor leaves their details. |
| `src/mail.js` | A small SMTP client that emails new leads to the client. |
| `src/auth.js` | Passwords and sign-in sessions for your agency and each client. |
| `site/app/` | The dashboard: clients, branding, knowledge, conversations, leads and reports. |
| `site/chat/` | The chat window visitors see, inside the client's website. |
| `site/widget.js` | The one line clients paste on their site: it adds the chat button. |
| `test/` | Tests using Node's built-in test runner. They use a pretend Claude and a pretend mail server. |

## Guidelines

- **Answers come from the client's content.** The assistant says when it doesn't know, and never makes up prices, times or promises.
- **Clients stay apart.** One client can never see another's pages, conversations or leads.
- **Your brand, not ours.** Nothing a visitor or client sees says Understudy.
- **Few dependencies.** The server uses Node and the Claude SDK; the pages use only the browser.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
