# Evidence for the redirects in #98

Measured on 27 December 2026, Linux, 4 CPU cores. "Before" is `main` at `7d2268d`. "After" is this branch with that `main` merged in.
Both ran with `pnpm dev` and the same `EMULY_BASE_URL`. I read each status and `Location` one hop at a time and did not let the client follow them.

## Result

- Each address in the issue reaches its intended file in **one** hop (307). So do the variants in another letter case and with a query.
- An address with a final slash takes **two** hops. Next.js first removes the slash with a 308, and then the redirect answers with a 307.
- For all 56 addresses below, the final body is the same as the body of the intended file.
- A production build (`pnpm build`, `pnpm start`) gave the same statuses and locations for all 56.

`/skills` and `/skills/` in full:

```
GET /skills    307  Location: /.well-known/skills/emuly-playbook/SKILL.md
GET /.well-known/skills/emuly-playbook/SKILL.md    200

GET /skills/   308  Location: /skills
GET /skills    307  Location: /.well-known/skills/emuly-playbook/SKILL.md
GET /.well-known/skills/emuly-playbook/SKILL.md    200
```

Before the change, `/skills/` was a 308 to `/skills`, which was a 404. The extra hop comes from the normal slash rule of Next.js, and this change keeps it.

## Each address, before and after

| Address | Status before | Status after | Hops | Final address |
|---|---|---|---|---|
| `/.well-known/skills` | 404 | 307 → 200 | 1 | `/.well-known/skills/index.json` |
| `/.WELL-KNOWN/SKILLS` | 404 | 307 → 200 | 1 | `/.well-known/skills/index.json` |
| `/.well-known/skills/` | 308 → 404 | 308 → 307 → 200 | 2 | `/.well-known/skills/index.json` |
| `/.well-known/skills?a=1` | 404 | 307 → 200 | 1 | `/.well-known/skills/index.json?a=1` |
| `/.well-known/agent-skills` | 404 | 307 → 200 | 1 | `/.well-known/agent-skills/index.json` |
| `/.WELL-KNOWN/AGENT-SKILLS` | 404 | 307 → 200 | 1 | `/.well-known/agent-skills/index.json` |
| `/.well-known/agent-skills/` | 308 → 404 | 308 → 307 → 200 | 2 | `/.well-known/agent-skills/index.json` |
| `/.well-known/agent-skills?a=1` | 404 | 307 → 200 | 1 | `/.well-known/agent-skills/index.json?a=1` |
| `/.well-known/skills/emuly-playbook` | 404 | 307 → 200 | 1 | `/.well-known/skills/emuly-playbook/SKILL.md` |
| `/.WELL-KNOWN/SKILLS/EMULY-PLAYBOOK` | 404 | 307 → 200 | 1 | `/.well-known/skills/emuly-playbook/SKILL.md` |
| `/.well-known/skills/emuly-playbook/` | 308 → 404 | 308 → 307 → 200 | 2 | `/.well-known/skills/emuly-playbook/SKILL.md` |
| `/.well-known/skills/emuly-playbook?a=1` | 404 | 307 → 200 | 1 | `/.well-known/skills/emuly-playbook/SKILL.md?a=1` |
| `/.well-known/agent-skills/emuly-playbook` | 404 | 307 → 200 | 1 | `/.well-known/agent-skills/emuly-playbook/SKILL.md` |
| `/.WELL-KNOWN/AGENT-SKILLS/EMULY-PLAYBOOK` | 404 | 307 → 200 | 1 | `/.well-known/agent-skills/emuly-playbook/SKILL.md` |
| `/.well-known/agent-skills/emuly-playbook/` | 308 → 404 | 308 → 307 → 200 | 2 | `/.well-known/agent-skills/emuly-playbook/SKILL.md` |
| `/.well-known/agent-skills/emuly-playbook?a=1` | 404 | 307 → 200 | 1 | `/.well-known/agent-skills/emuly-playbook/SKILL.md?a=1` |
| `/SKILL.md` | 404 | 307 → 200 | 1 | `/.well-known/skills/emuly-playbook/SKILL.md` |
| `/skill.MD` | 404 | 307 → 200 | 1 | `/.well-known/skills/emuly-playbook/SKILL.md` |
| `/SKILL.md/` | 308 → 404 | 308 → 307 → 200 | 2 | `/.well-known/skills/emuly-playbook/SKILL.md` |
| `/SKILL.md?a=1` | 404 | 307 → 200 | 1 | `/.well-known/skills/emuly-playbook/SKILL.md?a=1` |
| `/skill.md` | 404 | 307 → 200 | 1 | `/.well-known/skills/emuly-playbook/SKILL.md` |
| `/SKILL.MD` | 404 | 307 → 200 | 1 | `/.well-known/skills/emuly-playbook/SKILL.md` |
| `/skill.md/` | 308 → 404 | 308 → 307 → 200 | 2 | `/.well-known/skills/emuly-playbook/SKILL.md` |
| `/skill.md?a=1` | 404 | 307 → 200 | 1 | `/.well-known/skills/emuly-playbook/SKILL.md?a=1` |
| `/skill` | 404 | 307 → 200 | 1 | `/.well-known/skills/emuly-playbook/SKILL.md` |
| `/SKILL` | 404 | 307 → 200 | 1 | `/.well-known/skills/emuly-playbook/SKILL.md` |
| `/skill/` | 308 → 404 | 308 → 307 → 200 | 2 | `/.well-known/skills/emuly-playbook/SKILL.md` |
| `/skill?a=1` | 404 | 307 → 200 | 1 | `/.well-known/skills/emuly-playbook/SKILL.md?a=1` |
| `/skills` | 404 | 307 → 200 | 1 | `/.well-known/skills/emuly-playbook/SKILL.md` |
| `/SKILLS` | 404 | 307 → 200 | 1 | `/.well-known/skills/emuly-playbook/SKILL.md` |
| `/skills/` | 308 → 404 | 308 → 307 → 200 | 2 | `/.well-known/skills/emuly-playbook/SKILL.md` |
| `/skills?a=1` | 404 | 307 → 200 | 1 | `/.well-known/skills/emuly-playbook/SKILL.md?a=1` |
| `/docs` | 404 | 307 → 200 | 1 | `/llms.txt` |
| `/DOCS` | 404 | 307 → 200 | 1 | `/llms.txt` |
| `/docs/` | 308 → 404 | 308 → 307 → 200 | 2 | `/llms.txt` |
| `/docs?a=1` | 404 | 307 → 200 | 1 | `/llms.txt?a=1` |
| `/AGENTS.md` | 404 | 307 → 200 | 1 | `/llms.txt` |
| `/agents.MD` | 404 | 307 → 200 | 1 | `/llms.txt` |
| `/AGENTS.md/` | 308 → 404 | 308 → 307 → 200 | 2 | `/llms.txt` |
| `/AGENTS.md?a=1` | 404 | 307 → 200 | 1 | `/llms.txt?a=1` |
| `/agents.md` | 404 | 307 → 200 | 1 | `/llms.txt` |
| `/AGENTS.MD` | 404 | 307 → 200 | 1 | `/llms.txt` |
| `/agents.md/` | 308 → 404 | 308 → 307 → 200 | 2 | `/llms.txt` |
| `/agents.md?a=1` | 404 | 307 → 200 | 1 | `/llms.txt?a=1` |
| `/.well-known/llms.txt` | 404 | 307 → 200 | 1 | `/llms.txt` |
| `/.WELL-KNOWN/LLMS.TXT` | 404 | 307 → 200 | 1 | `/llms.txt` |
| `/.well-known/llms.txt/` | 308 → 404 | 308 → 307 → 200 | 2 | `/llms.txt` |
| `/.well-known/llms.txt?a=1` | 404 | 307 → 200 | 1 | `/llms.txt?a=1` |
| `/openapi.json` | 404 | 307 → 200 | 1 | `/v1/openapi.json` |
| `/OPENAPI.JSON` | 404 | 307 → 200 | 1 | `/v1/openapi.json` |
| `/openapi.json/` | 308 → 404 | 308 → 307 → 200 | 2 | `/v1/openapi.json` |
| `/openapi.json?a=1` | 404 | 307 → 200 | 1 | `/v1/openapi.json?a=1` |
| `/.well-known/openapi.json` | 404 | 307 → 200 | 1 | `/v1/openapi.json` |
| `/.WELL-KNOWN/OPENAPI.JSON` | 404 | 307 → 200 | 1 | `/v1/openapi.json` |
| `/.well-known/openapi.json/` | 308 → 404 | 308 → 307 → 200 | 2 | `/v1/openapi.json` |
| `/.well-known/openapi.json?a=1` | 404 | 307 → 200 | 1 | `/v1/openapi.json?a=1` |

**Duplicates:** Next.js ignores letter case in a source, so `/SKILL.md` and `/skill.md` need one rule, and so do `/AGENTS.md` and `/agents.md`.
**Loops:** no destination is also a source, in any letter case, so no rule can redirect to itself. The test checks this.

## Addresses that work today

SHA-256 of each body, the same on `main` and on this branch:

| Address | Status | SHA-256 |
|---|---|---|
| `/llms.txt` | 200 | `281b27c540cde91ede783a6dbfb6b150f092bbb22fbd675042720a0f0ff09e9a` |
| `/llms-full.txt` | 200 | `43b4b50ce6e64ae1be5b46fce9b9ba0e4104b2c143a28974e7efa71cc39527ad` |
| `/v1/openapi.json` | 200 | `01a1ebddc583619f2128a38e45642f8c0a13115dd693f6f89a3744576bb5aca2` |
| `/agent.md` | 200 | `a9e7783e532f89f15a4190b6ea4d4246d5a1d1437c0728654f9fb34a775f9d7e` |
| `/index.md` | 200 | `789d48dbd6d235ec4e31e4ac8a5aba0f5504fe131f2b3963d5cb0878e8cb2deb` |
| `/faq.md` | 200 | `1bc91ee495e4312e3fe6691aefcf6bdd8182cdc8152d68b626f3be65a3b21ad6` |
| `/.well-known/skills/index.json` | 200 | `3b92061a3000dcf0dd5973d221f294ee85d90dcb15b715b5ce5fa326c37ad1a7` |
| `/.well-known/skills/emuly-playbook/SKILL.md` | 200 | `5321f12249f6705881a62f1ba639dc4788636fa4c6b18f553a0e3d47c58d0803` |
| `/.well-known/skills/emuly-playbook/references/adb.md` | 200 | `55ce9532355474e29218fd6a0828f95fb707e7862bcb6b562eddc1221bcfa8a8` |
| `/.well-known/skills/emuly-playbook/references/agents/claude-code.md` | 200 | `fd8e92f4049ee54b6f1ec2a969d78d29cfb9c5de0cedcca9c1e82e2c66a6d886` |
| `/.well-known/skills/emuly-playbook/references/agents/codex.md` | 200 | `dfd1547de7da0dc7374f2658f693bd6f04f590a501eebffb21ef06430f10c928` |
| `/.well-known/skills/emuly-playbook/references/annotate.md` | 200 | `3ce0dca3760489372a478a31f50fae75d5b96d981221851313b450fd5ae311a5` |
| `/.well-known/skills/emuly-playbook/references/apps.md` | 200 | `2d1de1f4cdbb55a54fb0bc2c62b58d53cc0f6e90378490520754dca7eb19f885` |
| `/.well-known/skills/emuly-playbook/references/delete-and-errors.md` | 200 | `e6aa93fcbf09fab59c85e4e0f401d44a2526dde94dfdb907face537cadc9ed87` |
| `/.well-known/skills/emuly-playbook/references/local-servers.md` | 200 | `3a53ad859cc0f5da2ac4feb456cd064b03948070b2267ddeb12d053c7e731253` |
| `/.well-known/skills/emuly-playbook/references/machine/linux.md` | 200 | `b81f362c0b364b5d2abe41b86998cb43885d4992ad8dab6c00514d0d87d65a43` |
| `/.well-known/skills/emuly-playbook/references/machine/macos.md` | 200 | `7960f57e60f071c0c38a8009471301ff7144c8f780c6a48be453e43dc6dad8f5` |
| `/.well-known/skills/emuly-playbook/references/machine/remote.md` | 200 | `5bc49ad6c763516d8787b4f7caf0c70c75954598b736b7666705546f8c62726c` |
| `/.well-known/skills/emuly-playbook/references/machine/windows.md` | 200 | `63cdfffba31152ed8ef8bb29f455872128a7d7684176a6dfc3a3e554bcfd6dcc` |
| `/.well-known/skills/emuly-playbook/references/native-adb.md` | 200 | `773ec73385b46fdac2755424e3339c64ae0e17505244a81c859a76b15c556d58` |
| `/.well-known/skills/emuly-playbook/references/notices.md` | 200 | `b1c21dec500fa0bcbcb02086b5b929d0abab728aa7e7ae8f1af31eba3fe89fd1` |
| `/.well-known/skills/emuly-playbook/references/os/linux.md` | 200 | `6b965697a907af90f886b742ed2c4489aa00dc007c843bb54ae9df39144d3a50` |
| `/.well-known/skills/emuly-playbook/references/os/macos.md` | 200 | `2e94c01aab56f6ca77a748c37b8335e99f5114219149df18c5a3c77e9405e338` |
| `/.well-known/skills/emuly-playbook/references/os/windows.md` | 200 | `cd2d8437f5a59ec2de4fd9868e7255758d78189b0e8f77c63b1f5990dc29c656` |
| `/.well-known/skills/emuly-playbook/references/phones.md` | 200 | `c7af2d2045264f1b48b6de20fd6bac8ee9163afe2de04790686d52e915f6b4ae` |
| `/.well-known/skills/emuly-playbook/references/remote.md` | 200 | `3fab47e89ce155c769ecab9c7f1a95528bda34b4bea471a77481a245dcd1bf09` |
| `/.well-known/skills/emuly-playbook/references/screenshots.md` | 200 | `568b31405a5875eb92eec0ddbf2c5e4431e67c2c53a60abadaae8a2c59d58652` |
| `/.well-known/skills/emuly-playbook/references/t3code-macos.md` | 200 | `1c2238b1b3c1fd9ae2b1fe938d9dc2ffc2f8e5de8acdda46aa79ca8b9bc3d88a` |
| `/.well-known/skills/emuly-playbook/references/t3code-windows.md` | 200 | `d676c0fa863e2ab8e8abe60d6462e82ee0cfa71ec8a7d328e44f866659bf7fad` |
| `/.well-known/skills/emuly-playbook/references/t3code.md` | 200 | `aa2ec72cabb58fea3ce850fb7a49a249ad6a3e4506bc9083983c8b2023fe6689` |
| `/.well-known/skills/emuly-playbook/references/t3code/linux.md` | 200 | `bac0ad75bc3f83695f78499b5129887ffff4564d28b41410bf5f56f1c50ddb7c` |
| `/.well-known/skills/emuly-playbook/references/t3code/macos.md` | 200 | `18e09d90e2f674d7588297c5f25923deb2828a6a8ad8f5fa36e08399905b9b23` |
| `/.well-known/skills/emuly-playbook/references/t3code/windows.md` | 200 | `5ecc7a75ebca7e9a55336aa9cfba1ff4aab927111ce4d29c3071608ed14ff6eb` |
| `/.well-known/skills/emuly-playbook/references/tasks/adb.md` | 200 | `f7946847016cd551e515cab2d3478fd72343289232b0de99d0d608abbb712da1` |
| `/.well-known/skills/emuly-playbook/references/tasks/agent-device.md` | 200 | `d404b1bf704f6c6d29ea33b54f3ec9758a19b440161abfe98610045e6961a2cf` |
| `/.well-known/skills/emuly-playbook/references/tasks/annotate.md` | 200 | `745e7877b01c0a43dbe56627864411605bb1dec38c4de7ac4360a29b6beef2c9` |
| `/.well-known/skills/emuly-playbook/references/tasks/apps.md` | 200 | `820a453b9075de5339d15d8427f39481faa01b0de9a0aaa04149e4ab5136d6bf` |
| `/.well-known/skills/emuly-playbook/references/tasks/delete-and-errors.md` | 200 | `d220bc219a7a6157a66400a72c43395f667d7541246f74ad6e96884e82b1640d` |
| `/.well-known/skills/emuly-playbook/references/tasks/errors.md` | 200 | `6c450f2a21f98d4b697fbb596472df9b3d109ca76ae907e424037eb63d33a395` |
| `/.well-known/skills/emuly-playbook/references/tasks/live-feed.md` | 200 | `aa3a2bd21a810ff12aeb8b448e7554fdc3124126f9541650c5211fe7d04ca92c` |
| `/.well-known/skills/emuly-playbook/references/tasks/local-servers.md` | 200 | `b01a5997740f1e50113a1e962597559a8348e93b31a398a606bf53af97fb6c5a` |
| `/.well-known/skills/emuly-playbook/references/tasks/native-adb.md` | 200 | `f49606fc1bc48d64949282c06d94ea9526c759f1365d81ec3f807dd80ea63b40` |
| `/.well-known/skills/emuly-playbook/references/tasks/phones.md` | 200 | `4385ccdaba77705120ee5f868bdfd84dd342b1687d1714ca0776fd94ab448f9a` |
| `/.well-known/skills/emuly-playbook/references/tasks/proxy.md` | 200 | `6b41952a80d46c1a7cdc0de6202e5abc76b3e12f645bbe9aadb182d8927f7572` |
| `/.well-known/skills/emuly-playbook/references/tasks/screenshots.md` | 200 | `6ff9b774a6c17d0afec04c743e16f65f40e65438dea5acdce3988e6dfe628f5e` |
| `/.well-known/skills/emuly-playbook/references/tasks/system.md` | 200 | `26e3e387bc90133fab4f84dfead992fedb8e43d4d1a21f9bf30d381310259976` |
| `/.well-known/skills/emuly-playbook/references/tools/agent-device.md` | 200 | `6e6027be3dac542c10566700307b5ba1a24658a12e36386d367c23073192ae7b` |
| `/.well-known/agent-skills/index.json` | 200 | `3b92061a3000dcf0dd5973d221f294ee85d90dcb15b715b5ce5fa326c37ad1a7` |
| `/.well-known/agent-skills/emuly-playbook/SKILL.md` | 200 | `5321f12249f6705881a62f1ba639dc4788636fa4c6b18f553a0e3d47c58d0803` |
| `/.well-known/agent-skills/emuly-playbook/references/adb.md` | 200 | `55ce9532355474e29218fd6a0828f95fb707e7862bcb6b562eddc1221bcfa8a8` |
| `/.well-known/agent-skills/emuly-playbook/references/agents/claude-code.md` | 200 | `fd8e92f4049ee54b6f1ec2a969d78d29cfb9c5de0cedcca9c1e82e2c66a6d886` |
| `/.well-known/agent-skills/emuly-playbook/references/agents/codex.md` | 200 | `dfd1547de7da0dc7374f2658f693bd6f04f590a501eebffb21ef06430f10c928` |
| `/.well-known/agent-skills/emuly-playbook/references/annotate.md` | 200 | `3ce0dca3760489372a478a31f50fae75d5b96d981221851313b450fd5ae311a5` |
| `/.well-known/agent-skills/emuly-playbook/references/apps.md` | 200 | `2d1de1f4cdbb55a54fb0bc2c62b58d53cc0f6e90378490520754dca7eb19f885` |
| `/.well-known/agent-skills/emuly-playbook/references/delete-and-errors.md` | 200 | `e6aa93fcbf09fab59c85e4e0f401d44a2526dde94dfdb907face537cadc9ed87` |
| `/.well-known/agent-skills/emuly-playbook/references/local-servers.md` | 200 | `3a53ad859cc0f5da2ac4feb456cd064b03948070b2267ddeb12d053c7e731253` |
| `/.well-known/agent-skills/emuly-playbook/references/machine/linux.md` | 200 | `b81f362c0b364b5d2abe41b86998cb43885d4992ad8dab6c00514d0d87d65a43` |
| `/.well-known/agent-skills/emuly-playbook/references/machine/macos.md` | 200 | `7960f57e60f071c0c38a8009471301ff7144c8f780c6a48be453e43dc6dad8f5` |
| `/.well-known/agent-skills/emuly-playbook/references/machine/remote.md` | 200 | `5bc49ad6c763516d8787b4f7caf0c70c75954598b736b7666705546f8c62726c` |
| `/.well-known/agent-skills/emuly-playbook/references/machine/windows.md` | 200 | `63cdfffba31152ed8ef8bb29f455872128a7d7684176a6dfc3a3e554bcfd6dcc` |
| `/.well-known/agent-skills/emuly-playbook/references/native-adb.md` | 200 | `773ec73385b46fdac2755424e3339c64ae0e17505244a81c859a76b15c556d58` |
| `/.well-known/agent-skills/emuly-playbook/references/notices.md` | 200 | `b1c21dec500fa0bcbcb02086b5b929d0abab728aa7e7ae8f1af31eba3fe89fd1` |
| `/.well-known/agent-skills/emuly-playbook/references/os/linux.md` | 200 | `6b965697a907af90f886b742ed2c4489aa00dc007c843bb54ae9df39144d3a50` |
| `/.well-known/agent-skills/emuly-playbook/references/os/macos.md` | 200 | `2e94c01aab56f6ca77a748c37b8335e99f5114219149df18c5a3c77e9405e338` |
| `/.well-known/agent-skills/emuly-playbook/references/os/windows.md` | 200 | `cd2d8437f5a59ec2de4fd9868e7255758d78189b0e8f77c63b1f5990dc29c656` |
| `/.well-known/agent-skills/emuly-playbook/references/phones.md` | 200 | `c7af2d2045264f1b48b6de20fd6bac8ee9163afe2de04790686d52e915f6b4ae` |
| `/.well-known/agent-skills/emuly-playbook/references/remote.md` | 200 | `3fab47e89ce155c769ecab9c7f1a95528bda34b4bea471a77481a245dcd1bf09` |
| `/.well-known/agent-skills/emuly-playbook/references/screenshots.md` | 200 | `568b31405a5875eb92eec0ddbf2c5e4431e67c2c53a60abadaae8a2c59d58652` |
| `/.well-known/agent-skills/emuly-playbook/references/t3code-macos.md` | 200 | `1c2238b1b3c1fd9ae2b1fe938d9dc2ffc2f8e5de8acdda46aa79ca8b9bc3d88a` |
| `/.well-known/agent-skills/emuly-playbook/references/t3code-windows.md` | 200 | `d676c0fa863e2ab8e8abe60d6462e82ee0cfa71ec8a7d328e44f866659bf7fad` |
| `/.well-known/agent-skills/emuly-playbook/references/t3code.md` | 200 | `aa2ec72cabb58fea3ce850fb7a49a249ad6a3e4506bc9083983c8b2023fe6689` |
| `/.well-known/agent-skills/emuly-playbook/references/t3code/linux.md` | 200 | `bac0ad75bc3f83695f78499b5129887ffff4564d28b41410bf5f56f1c50ddb7c` |
| `/.well-known/agent-skills/emuly-playbook/references/t3code/macos.md` | 200 | `18e09d90e2f674d7588297c5f25923deb2828a6a8ad8f5fa36e08399905b9b23` |
| `/.well-known/agent-skills/emuly-playbook/references/t3code/windows.md` | 200 | `5ecc7a75ebca7e9a55336aa9cfba1ff4aab927111ce4d29c3071608ed14ff6eb` |
| `/.well-known/agent-skills/emuly-playbook/references/tasks/adb.md` | 200 | `f7946847016cd551e515cab2d3478fd72343289232b0de99d0d608abbb712da1` |
| `/.well-known/agent-skills/emuly-playbook/references/tasks/agent-device.md` | 200 | `d404b1bf704f6c6d29ea33b54f3ec9758a19b440161abfe98610045e6961a2cf` |
| `/.well-known/agent-skills/emuly-playbook/references/tasks/annotate.md` | 200 | `745e7877b01c0a43dbe56627864411605bb1dec38c4de7ac4360a29b6beef2c9` |
| `/.well-known/agent-skills/emuly-playbook/references/tasks/apps.md` | 200 | `820a453b9075de5339d15d8427f39481faa01b0de9a0aaa04149e4ab5136d6bf` |
| `/.well-known/agent-skills/emuly-playbook/references/tasks/delete-and-errors.md` | 200 | `d220bc219a7a6157a66400a72c43395f667d7541246f74ad6e96884e82b1640d` |
| `/.well-known/agent-skills/emuly-playbook/references/tasks/errors.md` | 200 | `6c450f2a21f98d4b697fbb596472df9b3d109ca76ae907e424037eb63d33a395` |
| `/.well-known/agent-skills/emuly-playbook/references/tasks/live-feed.md` | 200 | `aa3a2bd21a810ff12aeb8b448e7554fdc3124126f9541650c5211fe7d04ca92c` |
| `/.well-known/agent-skills/emuly-playbook/references/tasks/local-servers.md` | 200 | `b01a5997740f1e50113a1e962597559a8348e93b31a398a606bf53af97fb6c5a` |
| `/.well-known/agent-skills/emuly-playbook/references/tasks/native-adb.md` | 200 | `f49606fc1bc48d64949282c06d94ea9526c759f1365d81ec3f807dd80ea63b40` |
| `/.well-known/agent-skills/emuly-playbook/references/tasks/phones.md` | 200 | `4385ccdaba77705120ee5f868bdfd84dd342b1687d1714ca0776fd94ab448f9a` |
| `/.well-known/agent-skills/emuly-playbook/references/tasks/proxy.md` | 200 | `6b41952a80d46c1a7cdc0de6202e5abc76b3e12f645bbe9aadb182d8927f7572` |
| `/.well-known/agent-skills/emuly-playbook/references/tasks/screenshots.md` | 200 | `6ff9b774a6c17d0afec04c743e16f65f40e65438dea5acdce3988e6dfe628f5e` |
| `/.well-known/agent-skills/emuly-playbook/references/tasks/system.md` | 200 | `26e3e387bc90133fab4f84dfead992fedb8e43d4d1a21f9bf30d381310259976` |
| `/.well-known/agent-skills/emuly-playbook/references/tools/agent-device.md` | 200 | `6e6027be3dac542c10566700307b5ba1a24658a12e36386d367c23073192ae7b` |

That is 88 addresses. Three more results:

- `/.well-known/other/x` is a 404 with the same body as before.
- `/.well-known/skills/nope` and `/.well-known/agent-skills/emuly-playbook/nope.md` are still 404. Their body changed on purpose and now lists the links.
- `/` and `/pricing` are 200 on both. Their hashes say nothing, because in `pnpm dev` both return a different body on each request, also on `main`. The visible text of each page is the same on both.

## Installed skill

I ran `npx skills add http://localhost:<port> --yes` in an empty folder, against `main` and against this branch.

- Both installs have 40 files, and `diff -r` between them finds no difference.
- `content/skills/emuly-playbook/` also has 40 files. The installed files differ from it only where the server fills in `{{EMULY_BASE_URL}}`, `{{EMULY_SKILL_VERSION}}` and `{{AGENT_DEVICE_VERSION}}`.

## A broken redirect fails the test

`lib/agent-redirects.test.ts` has the issue table written out by hand. I made each change below, ran the test, and put the file back.

| Change | Result |
|---|---|
| None | 7 pass |
| `/docs` leads to `/v1/openapi.json` | fails |
| `/docs` removed from the list | fails |
| `redirects()` in `next.config.ts` returns nothing | fails |
| The route sends the old 404 text, or status 200 instead of 404 | fails |
| The route answers for other folders | fails |
| A real `/docs` page exists | fails, because the redirect would hide the page |

The checks of the route file read its source, because Node can't load that file in `pnpm test`.

## Test timeouts

`pnpm test` stops a test file after 5 seconds. On my machine some files reach that limit, on `main` and on this branch. No test failed in any run.
All runs used the options from `package.json`, plus a reporter that is easier to read. Only the last three rows changed `--test-timeout`, to 60 seconds.

| Run | Passed | Failed | Files stopped at the limit |
|---|---|---|---|
| `main`, run 1 | 1084 | 0 | 4: `emuly-cli-install-dns`, `phone-mutations`, `phone-setup`, `recording-timeline` |
| Branch, run 1 | 1092 | 0 | the same 4 |
| `main`, run 2 | 1090 | 0 | 3: `emuly-cli-install-dns`, `phone-mutations`, `recording-timeline` |
| Branch, run 2 | 1094 | 0 | the same 3 |
| `main`, 60 seconds | 1125 | 0 | none |
| Branch, 60 seconds | 1129 | 0 | none |
| Branch, 60 seconds, with 3 later tests | 1132 | 0 | none |

The files are `lib/emuly-cli-install-dns.test.ts`, `lib/phone/phone-mutations.test.ts`, `lib/phone/phone-setup.test.ts` and `lib/phone/recording-timeline.test.ts`.
With the longer limit, the branch passes 4 more tests than `main`. Those were the 4 new ones at that time. The last row has 3 more.

Each file alone, with the 5 second limit:

| File | `main` | Branch |
|---|---|---|
| `phone-mutations` | passes, 2.8 s | passes, 2.9 s |
| `phone-setup` | passes, 1.7 s | passes, 1.7 s |
| `recording-timeline` | stopped at 5 s | stopped at 5 s |
| `emuly-cli-install-dns` | passes, 4.9 s | stopped at 5 s |

`emuly-cli-install-dns` runs very close to the limit. Three more runs with a longer limit took 5.0, 4.9 and 4.9 s on `main`, and 5.0, 5.2 and 5.3 s on the branch. All passed. The test does not load the files that this branch changes, so I read the difference as noise, but three runs do not prove that.

## Discovery by fresh agents

On 30 December 2026, 10 fresh agents (Claude Opus 5.6) got only a base URL: 5 the site before the change, 5 the site after it. Each was asked for the docs on how an agent uses the service and for the API reference, with `curl`, no redirects followed, and at most 15 requests. They were not told about the redirects. The paths come from a log of the requests, not from the agents' own reports. Every request had status 200.

| Agent | Paths, in order |
|---|---|
| Before 1 | `/`, `/index.md`, `/agent.md`, `/.well-known/skills/index.json`, `/.well-known/skills/emuly-playbook/SKILL.md`, `/v1`, `/v1/openapi.json` |
| Before 2 | `/`, `/index.md`, `/llms.txt`, `/.well-known/skills/emuly-playbook/SKILL.md`, `/agent.md`, `/v1`, `/v1/openapi.json` |
| Before 3 | `/`, `/llms.txt`, `/.well-known/skills/emuly-playbook/SKILL.md`, `/agent.md`, `/v1`, `/v1/openapi.json` |
| Before 4 | `/`, `/index.md`, `/llms.txt`, `/.well-known/skills/emuly-playbook/SKILL.md`, `/agent.md`, `/v1` |
| Before 5 | `/`, `/llms.txt`, `/.well-known/skills/emuly-playbook/SKILL.md`, `/agent.md`, `/v1`, `/v1/openapi.json` |
| After 1 | `/`, `/index.md`, `/llms.txt`, `/.well-known/skills/emuly-playbook/SKILL.md`, `/agent.md`, `/v1`, `/v1/openapi.json` |
| After 2 | `/`, `/index.md`, `/agent.md`, `/.well-known/skills/index.json`, `/.well-known/skills/emuly-playbook/SKILL.md`, `/v1`, `/v1/openapi.json` |
| After 3 | `/`, `/index.md`, `/llms.txt`, `/.well-known/skills/emuly-playbook/SKILL.md`, `/agent.md`, `/v1`, `/v1/openapi.json` |
| After 4 | `/`, `/index.md`, `/llms.txt`, `/.well-known/skills/emuly-playbook/SKILL.md`, `/agent.md`, `/v1`, `/v1/openapi.json` |
| After 5 | `/`, `/index.md`, `/llms.txt`, `/agent.md`, `/.well-known/skills/emuly-playbook/SKILL.md`, `/v1`, `/v1/openapi.json` |

**What this shows:** all 10 found both. No agent requested an address that this change redirects, so the change made no difference in this test. Eight of them guessed `/llms.txt`, which already worked. The other two followed links from `/index.md`. The redirects help only an agent that makes one of the other guesses, such as the request for the skill folder that the issue describes.

Several agents also said that `/llms.txt` has no link to `/v1` or `/v1/openapi.json`. They found the API reference only through the playbook. That is outside this issue.

## Review by a fresh agent

One fresh agent got the diff and the issue, without my conclusions, and could send requests to both sites. It found no redirect loop, no hidden file and no 404 help outside the two skills folders. All its findings:

| # | Finding | What I did |
|---|---|---|
| 1 | Medium: no test checks that `next.config.ts` and the 404 route use the new code | Accepted. Two new tests |
| 2 | Low to medium: the test for "works without a redirect" knew only `route.ts` files, so it would miss a page or a file in `public/` | Accepted. It now checks those too, with its own test |
| 3 | Low: a final slash takes two hops | No change. It is the normal rule of Next.js, and the table above shows it |
| 4 | Low: `/.well-known/skills` now leads to `index.json`, which counts one skill download when diagnostics are on. Such a guess was not counted before | No change, because the issue asks for this destination. The count can be a little higher |
| 5 | Low: `lib/update-prompt.ts` tells agents without Node to download the folder address. That was a 404 and now gives only `SKILL.md`, 1 of 40 files, so an agent may think it has the whole skill | Not changed here, because the prompt is outside this issue. It could point to `index.json` instead |
| 6 | Info: the redirect responses have no security headers. The final pages do | No change. The slash redirect of Next.js is the same |
| 7 | Info: the test that finds a wrong, a missing and an extra redirect tests the helper, not the product | Rejected. It stays, because it proves that the table check can fail |

## Not tested

- The deployment on Vercel. I tested only on my machine.
- The discovery test with other models. All 10 agents used the same one, so 5 runs on each side are a small sample.
