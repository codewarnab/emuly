import type { Article } from "./article";
import { agentGuides } from "./coding-agents";
import { CLAUDE_DUET } from "./claude-duet";
import { AI_AGENTS } from "./ai-agents";
import { ANDROID_EMULATOR, MULTI_VERSION, PLAY_STORE, versionGuides } from "./android-versions";
import { APK_ONLINE } from "./test-apk-online";
import { CODESPACES } from "./codespaces";
import { LOW_RAM } from "./low-ram-laptop";
import { NO_VTX } from "./without-vt-x";
import { CLOUD_FREE } from "./cloud-free";
import { GENYMOTION_ALTERNATIVES, VS_GENYMOTION } from "./genymotion";
import { IOS_ONLINE } from "./ios-simulator-online";
import { PRICING } from "./pricing";
import { AGENT_MCP } from "./agent-mcp";
import { APPETIZE_ALTERNATIVES, VS_APPETIZE } from "./appetize";
import { BROWSERSTACK_ALTERNATIVES, VS_BROWSERSTACK } from "./browserstack";
import { alternativesHub, vsHub } from "./hubs";

/** Every guide. Add a new one here, then add its page and .md route (see any guide folder). */
const GUIDES: Article[] = [ANDROID_EMULATOR, CLOUD_FREE, PRICING, AI_AGENTS, MULTI_VERSION, PLAY_STORE, CLAUDE_DUET, APK_ONLINE, CODESPACES, LOW_RAM, NO_VTX, AGENT_MCP, IOS_ONLINE, GENYMOTION_ALTERNATIVES, VS_GENYMOTION, APPETIZE_ALTERNATIVES, VS_APPETIZE, BROWSERSTACK_ALTERNATIVES, VS_BROWSERSTACK];

export const ARTICLES: Article[] = [...GUIDES, ...versionGuides.map(g => g.article), ...agentGuides.map(g => g.article), alternativesHub(GUIDES), vsHub(GUIDES)];
