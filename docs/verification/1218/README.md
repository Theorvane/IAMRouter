# Playground chat verification (#1218)

Checked on 2026-12-23 in headless Chrome with real mouse, keyboard and file input. The database was a disposable PGlite instance, and the only upstream was a synthetic loopback server. No provider was contacted or billed, and nothing was deployed.

## Reproduce

Run `node --experimental-strip-types scripts/self-service-browser-fixture.ts` and open:

- `http://127.0.0.1:19411/management#playground`: the built-in console, with the served page, script, stylesheet and content security policy.
- `http://127.0.0.1:19411/?view=playground`: the React workspace. `locale=ko`, `theme=dark` and `role=reader` select a variant.

`POST /fixture/upstream?mode=<mode>` controls the upstream: `normal`, `primary-down` (HTTP 503 from `upstream-a`), `all-down`, `hold` (never answers) or `no-usage`. The synthetic answer repeats how many messages it received and the first and latest question, which proves the replayed context. `GET /fixture/evidence` lists the calls the upstream really received.

## Results

Every row passed in both consoles at 1440×900 unless noted.

| Case | Observed |
| --- | --- |
| Direct model | `demo/model-b`, chosen by keyboard search, answered from `upstream-b · local-provider` with latency and `10 tokens (5 in, 5 out)` |
| Multi-turn | The second question reached the model with four messages, including the first question and the system prompt |
| Router with a failed first choice | The upstream log shows `upstream-a` 503, then `upstream-b` 200; the page shows `1 fallback` and `The provider had a server error (HTTP 503)` |
| Stop and Retry | Stop closed both the browser and the upstream request; Retry answered the same question |
| Error | With every upstream down, both attempts and a next step were shown, without the upstream error body |
| Missing usage | `Tokens not reported`, not zero |
| Clear | Needed two clicks; no prompt text was in local storage |
| No activated models | The page links to Models |
| Read-only role (workspace) | Names the missing permission and shows no Send button |
| Attachments, rename, delete, leaving and returning (workspace) | A Markdown file was sent, an image was refused by name, and the conversation survived navigation |
| Model list refresh fails or returns malformed eligibility (desktop and mobile) | The verified choices stayed, with an error and a retry; the retry recovered |
| Six overlapping file drops with slow reads (desktop and mobile) | Five were accepted and the sixth refused; sending waited for the reads |
| New chat while files are being read (desktop and mobile) | The new chat stayed empty and sent no file; the draft and its five files were waiting in the first conversation |
| Mobile, 390×844 | Korean built-in console and dark workspace: no horizontal overflow; both side panes open as overlays |

After the rebase onto #1219, every scenario above except the pages for no activated models, the read-only role and attachment, rename and delete handling was run again. This journey was added in both consoles, on desktop and mobile:

1. On Routing & Fallback, the second model was moved to first place and saved.
2. In the Playground, that router called only the new first choice.
3. With the first choice failing, the upstream log showed its 503 and then the second model's 200, and the page showed the same order and reason.
4. After the first model was turned off on Models, the Playground no longer offered it and the router called only the second model.

The three review rows were first checked on 2026-12-24 after the review of #1220. The failed lists, one failed request and the slow file reads were injected in the page.

There were no script or content security policy errors. The only console entries were the expected HTTP 502 of the error case and the fixture's missing favicon.

## Not verified

Real providers, Jev decisions in the browser, screen readers, Safari and Firefox.

## Screenshots

![Router fallback in the built-in console](../../../test/fixtures/1218-playground-chat/console-router-fallback.png)
![Failed request in the built-in console](../../../test/fixtures/1218-playground-chat/console-error.png)
![Waiting, with Stop](../../../test/fixtures/1218-playground-chat/console-waiting-stop.png)
![No activated models](../../../test/fixtures/1218-playground-chat/console-no-models.png)
![Multi-turn conversation in the workspace](../../../test/fixtures/1218-playground-chat/workspace-multi-turn.png)
![Router and model picker](../../../test/fixtures/1218-playground-chat/workspace-target-picker.png)
![Settings and a refused attachment](../../../test/fixtures/1218-playground-chat/workspace-settings-attachments.png)
![Korean mobile fallback](../../../test/fixtures/1218-playground-chat/console-mobile-ko-fallback.png)
![Korean mobile settings](../../../test/fixtures/1218-playground-chat/console-mobile-ko-settings.png)
![Dark mobile workspace](../../../test/fixtures/1218-playground-chat/workspace-mobile-dark.png)
![Failed model list refresh](../../../test/fixtures/1218-playground-chat/console-refresh-failed.png)
![Router ranked on the Routing page on mobile](../../../test/fixtures/1218-playground-chat/workspace-mobile-ranked-router.png)
![Forced fallback of that router in the Playground](../../../test/fixtures/1218-playground-chat/console-ranked-router-fallback.png)
![Files being read on mobile](../../../test/fixtures/1218-playground-chat/workspace-mobile-files-reading.png)
