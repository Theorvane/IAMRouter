# Settings-only theme screenshots

Captured on December 28, 2026 for [THE-274](https://linear.app/theorvane/issue/THE-274) and [#1261](https://github.com/Theorvane/IAMRouter/issues/1261). The actual UI source is main `4862e4d9dafbff3b6f18de18f5725fda57bd01cf`, the verified merge of [#1259](https://github.com/Theorvane/IAMRouter/pull/1259). It includes design-system 2.4.0 and removes appearance controls from signed-out pages. Earlier THE-270 and README feature screenshots are historical evidence, not illustrations of the current signed-out controls.

## Scope and isolation

- A clean, separate local documentation clone was resumed and fast-forwarded to the verified merge before creating the issue branch. The active THE-276 checkout and its scratch resources were not used or modified.
- Built-in and sign-in captures use unchanged `managementBrowserResponse` HTML, script, stylesheet and brand assets. The workspace uses unchanged `ManagementShadcnApp`, the real `createManagementBrowserServer` document and the existing stylesheet builder. Only the workspace entry point selects the initial captured view.
- Disposable HTTP listeners bind **loopback only**, separately for signed-out, built-in and workspace states. Every API reply is synthetic and same-origin. There is no database, real authentication, credential, cookie, issuer, provider, decision service or production connection. The harness has no upstream transport.
- `user:demo-builder`, `demo/atlas-chat`, `demo-atlas`, the prompt, reply and token counts are invented fixtures. Settings captures use a non-admin member without routing-write authority; Playground captures use a non-admin member with the existing `routingWrite` capability required by the current UI, plus `selfServiceModels` and `livePlayground`. This does not demonstrate real permission evaluation or grant access to a service.
- Playground sends an actual local POST to the fixture, whose hard-coded answer explicitly identifies itself as synthetic. Its unchanged provider-charge notice describes production behavior; this fixture cannot call or charge a provider. SSO is only a mocked capability/tab; no redirect or token exchange occurs.

## Capture inventory

All images are direct 1440×1000 viewport captures at device scale factor 1 using Orca's browser. Every committed PNG was opened and visually inspected. Text, icons, selected states and controls are readable; there is no horizontal document overflow, error banner, real identity, hostname or secret. The embedded Korean language choice is unchanged product UI within the otherwise English session. No pixels, text or controls were composited, retouched or fabricated.

| Surface | Default Theorvane | Representative palettes |
| --- | --- | --- |
| Signed-out | [Light](signin-theorvane-light.png), [Dark](signin-theorvane-dark.png) | Saved appearance only; no appearance controls |
| Built-in Settings | [Light](builtin-settings-theorvane-light.png), [Dark](builtin-settings-theorvane-dark.png) | [Catppuccin Dark](builtin-settings-catppuccin-dark.png), [Tokyo Night Dark](builtin-settings-tokyo-night-dark.png) |
| Workspace Settings | [Light](workspace-settings-theorvane-light.png), [Dark](workspace-settings-theorvane-dark.png) | [Catppuccin Dark](workspace-settings-catppuccin-dark.png), [Tokyo Night Dark](workspace-settings-tokyo-night-dark.png) |
| Member Playground | Same selected palette as Settings | [Built-in Catppuccin Dark](builtin-playground-catppuccin-dark.png), [Workspace Tokyo Night Dark](workspace-playground-tokyo-night-dark.png) |

Built-in Settings shows all seven palette buttons. Workspace Settings uses a native dropdown; its actual option list was verified as Theorvane, Catppuccin, Tokyo Night, Nord, GitHub, Gruvbox and Solarized. Native popup pixels are omitted by this browser's screenshot engine, so the workspace images show the selected value rather than a manufactured expanded list. Both Settings screens visibly retain System, Light and Dark buttons.

## Verification

[Browser evidence](browser-verification.json) records all **42** authenticated palette/mode combinations (7 palettes × 3 modes × 2 surfaces), saved values, resolved mode and no horizontal overflow. System resolved according to the browser's actual OS preference; both explicit Light and Dark were separately exercised. Reload retained Solarized Dark on both fixture origins. All seven option labels matched exactly on both surfaces. Signed-out Light and Dark captured zero palette/mode controls; their saved state was seeded by the harness on the separate signed-out fixture origin, not chosen through signed-out controls.

The final browser evidence contains 30 recorded requests, all loopback, with no console entries. The only non-200 responses are expected signed-out session `401` responses. Both Playground fixture POSTs returned `200`. API request metadata since the final fixture restart is recorded separately. No headers, cookies, request/response bodies or tokens are logged. The evidence is bounded capture metadata, not a network audit of all earlier fixture experiments.

[Screenshot manifest](screenshots.json) pins dimensions, byte sizes, SHA-256 file hashes and decompressed PNG scanline hashes. The 12 images total **1,383,213 bytes**, and each is below 140 KB. Optimization only recompresses IDAT with zlib level 9, preserving scanlines and all other chunks. Production source, dependencies, workflows, tests and brand assets remain unchanged by this documentation PR.

The repository check is run for this branch; exact-head Checks and Container workflow results are reported on the PR. Native PostgreSQL integration coverage is CI-owned when no local test database URL is supplied. Independent `sjungwon03-ai` COMMENT review is a separate gate; these captures imply no approval, merge, deployment or production acceptance.

## Reproduce the isolated illustration

In a disposable clone of the baseline, install the locked dependencies with `npm ci --ignore-scripts --no-audit --no-fund`. Save the fixture below as `.theme-capture.ts` at the repository root and run `node --experimental-strip-types .theme-capture.ts`. The file is scratch material and must not be committed, deployed or exposed through ingress. The three listeners are separate local fixture origins; they deliberately do not share browser preferences.

Open `/management#settings` on the built-in or workspace listener. Set the synthetic session's `routingWrite` field to `false` during the Settings pass; select palettes and modes through the actual controls and reload to verify persistence. For the Playground pass restart with `routingWrite: true` as shown below, select Playground through the sidebar (or start the workspace at `#playground`), send `Explain where this demo stores theme preferences.`, and wait for **Answer received**. For the signed-out fixture, seed only `iamrouter.palette=theorvane` and `iamrouter.theme=light` or `dark` in its disposable browser storage, then reload `/management`. No sign-in is attempted. Capture at 1440×1000; preserve the native control shape and do not add controls to reveal dropdown choices. Stop with Ctrl-C and remove the scratch file after capture.

```ts
/** Disposable THE-274 illustration only; no real authentication or upstream. */
import { createNodeRequestServer } from './src/gateway/node-request-server.ts';
import { createManagementBrowserServer } from './src/management/browser-http.ts';
import { managementBrowserResponse } from './src/management/builtin-management-browser.ts';
import { buildManagementShadcnAssets } from './scripts/build-management-shadcn.ts';
import { build } from 'esbuild';
const session = { principalId: 'user:demo-builder', csrf: 'inert-demo-control', authMethod: 'standard', capabilities: {selfServiceModels:true,livePlayground:true}, permissions:{isAdmin:false,iamRead:false,iamWrite:false,routingRead:false,routingWrite:true} };
const model = {id:'demo/atlas-chat',displayName:'Demo Atlas Chat',accountId:'demo-atlas',upstreamModelId:'demo-atlas-chat',enabled:true,modality:'chat',classificationSource:'provider',maxInputTokens:32768,maxOutputTokens:4096,timeoutMs:30000,capabilities:['text'],basePath:'/v1',liabilityCeilingUsd:'1'};
const requests: {surface:string;method:string;path:string;status:number}[]=[];
function synthetic(signedIn:boolean,surface:string) {return async (request:Request) => {
  const path=new URL(request.url).pathname;
  let value:unknown;let status=200;
  if(path==='/management/auth/session') {value=signedIn?session:{error:'unauthenticated'};status=signedIn?200:401;}
  else if(path==='/management/auth/bootstrap') value={csrf:'inert-demo-control',methods:{standard:{enabled:true},sso:{enabled:true,label:'Demo organization SSO'}},signup:{enabled:false}};
  else if(path==='/management/v1/me') value={principalId:session.principalId};
  else if(path==='/management/v1/registered-models') value={data:[model],accounts:[{accountId:'demo-atlas',eligible:true}]};
  else if(path==='/management/v1/router-models') value={generation:1,routers:[]};
  else if(path==='/management/v1/models') value={data:[{id:model.id}]};
  else if(path==='/management/v1/playground/test' && request.method==='POST') value={model:model.id,provider:'demo-atlas',response:{choices:[{message:{role:'assistant',content:'This is a synthetic local reply. Theme choices stay in this browser; no live model was called.'}}],usage:{prompt_tokens:12,completion_tokens:22,total_tokens:34}},usage:{inputTokens:12,outputTokens:22,totalTokens:34}};
  else {value={error:'fixture endpoint unavailable'};status=404;}
  requests.push({surface,method:request.method,path,status});
  return Response.json(value,{status});
};}
const servers=[];
for(const [port,signedIn,surface] of [[19471,false,'signin'],[19472,true,'builtin']] as const) {
 let origin=`http://127.0.0.1:${port}`;
 const handler=synthetic(signedIn,surface);
 const server=createNodeRequestServer(async request=> {
  if(new URL(request.url).pathname==='/fixture/evidence') return Response.json(requests);
  return managementBrowserResponse(request,origin)??handler(request);
 });
 await new Promise<void>(resolve=>server.listen(port,'127.0.0.1',resolve));servers.push(server);
}
const assets=await buildManagementShadcnAssets();
const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`import {mountManagementShadcnApp} from './src/management/shadcn/main.tsx';mountManagementShadcnApp(document.getElementById('app'),{request:(path,init)=>fetch(path,init),initialView:location.hash.slice(1)||'settings'});`},bundle:true,platform:'browser',format:'esm',jsx:'automatic',write:false,define:{'process.env.NODE_ENV':'"production"'}});
const workspace=createManagementBrowserServer({javascript:bundle.outputFiles[0]!.text,stylesheet:assets.stylesheet,application:synthetic(true,'workspace')});
await new Promise<void>(resolve=>workspace.listen(19473,'127.0.0.1',resolve));servers.push(workspace);
console.log('THE-274 synthetic fixtures ready: signed-out 19471, built-in 19472, workspace 19473; loopback only.');
for(const signal of ['SIGINT','SIGTERM'] as const) process.once(signal,()=>{for(const server of servers){server.closeAllConnections();server.close();}process.exit(0);});
```
