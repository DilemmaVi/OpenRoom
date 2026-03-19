/**
 * Backend App Registry Service
 * 
 * Dynamically loads App action definitions from meta.yaml files,
 * builds Tool Definitions for LLM function calling, and generates
 * a dynamic System Prompt.
 * 
 * Mirrors the frontend's appRegistry.ts but for backend Agent use.
 */

import { readFileSync, existsSync, readdirSync } from 'fs';
import { join, resolve } from 'path';

// ============ Types ============

export interface AppActionParam {
  name: string;
  type: string;
  description: string;
  required?: boolean;
  enum?: string[];
}

export interface AppActionDef {
  name: string;
  description: string;
  params: AppActionParam[];
}

export interface AppDef {
  appId: number;
  appName: string;
  displayName: string;
  route: string;
  actions: AppActionDef[];
}

// ============ OS Built-in Actions ============

const OS_ACTIONS: AppActionDef[] = [
  {
    name: 'OPEN_APP',
    description: 'Open a specified app by app_id',
    params: [{ name: 'app_id', type: 'string', description: 'Application ID to open', required: true }],
  },
  {
    name: 'CLOSE_APP',
    description: 'Close a specified app by app_id',
    params: [{ name: 'app_id', type: 'string', description: 'Application ID to close', required: true }],
  },
  {
    name: 'SET_WALLPAPER',
    description: 'Change the desktop wallpaper. wallpaper_url must be a https URL or data URL.',
    params: [{ name: 'wallpaper_url', type: 'string', description: 'https or data URL for the wallpaper', required: true }],
  },
];

// ============ Static App Registry ============

const APP_STATIC_REGISTRY: Array<{
  appId: number;
  appName: string;
  displayName: string;
  route: string;
  sourceDir?: string;
}> = [
  { appId: 1, appName: 'os', displayName: 'OS', route: '/home' },
  { appId: 2, appName: 'twitter', displayName: 'Twitter', route: '/twitter', sourceDir: 'Twitter' },
  { appId: 3, appName: 'musicPlayer', displayName: 'Music Player', route: '/musicPlayer', sourceDir: 'MusicApp' },
  { appId: 4, appName: 'diary', displayName: 'Diary', route: '/diary', sourceDir: 'Diary' },
  { appId: 8, appName: 'album', displayName: 'Album', route: '/album', sourceDir: 'Album' },
  { appId: 9, appName: 'gomoku', displayName: 'Gomoku', route: '/gomoku', sourceDir: 'Gomoku' },
  { appId: 10, appName: 'freecell', displayName: 'FreeCell', route: '/freecell', sourceDir: 'FreeCell' },
  { appId: 11, appName: 'email', displayName: 'Email', route: '/email', sourceDir: 'Email' },
  { appId: 12, appName: 'chess', displayName: 'Chess', route: '/chess', sourceDir: 'Chess' },
  { appId: 13, appName: 'evidencevault', displayName: 'Evidence Vault', route: '/evidencevault', sourceDir: 'EvidenceVault' },
  { appId: 14, appName: 'cyberNews', displayName: 'CyberNews', route: '/cyberNews', sourceDir: 'CyberNews' },
];

// ============ Registry State ============

let APP_REGISTRY: AppDef[] = [];
let _loaded = false;

/**
 * Locate meta.yaml path for a given sourceDir.
 * Tries multiple candidate paths to handle different deployment layouts.
 */
function findMetaYaml(sourceDir: string): string | null {
  // Candidate paths relative to the backend package
  const candidates = [
    // Monorepo: backend is at apps/backend, frontend at apps/webuiapps
    resolve(__dirname, '../../webuiapps/src/pages', sourceDir, 'meta/meta_en/meta.yaml'),
    resolve(__dirname, '../../webuiapps/src/pages', sourceDir, 'meta/meta_cn/meta.yaml'),
    // Alternative: environment variable
    process.env.FRONTEND_SRC ? join(process.env.FRONTEND_SRC, 'pages', sourceDir, 'meta/meta_en/meta.yaml') : '',
    process.env.FRONTEND_SRC ? join(process.env.FRONTEND_SRC, 'pages', sourceDir, 'meta/meta_cn/meta.yaml') : '',
    // Absolute path from env
    process.env.META_DIR ? join(process.env.META_DIR, sourceDir, 'meta/meta_en/meta.yaml') : '',
  ];

  for (const p of candidates) {
    if (p && existsSync(p)) {
      return p;
    }
  }
  return null;
}

/**
 * Parse action definitions from meta.yaml content.
 * Handles the standard YAML array format used in the project.
 */
function parseMetaYamlActions(yamlContent: string): AppActionDef[] {
  const actions: AppActionDef[] = [];

  // Check for actions: [] (inline empty)
  if (/^actions:\s*\[\]\s*$/m.test(yamlContent)) return actions;

  // Find the actions: section
  const actionsMatch = yamlContent.match(/^actions:\s*$/m);
  if (!actionsMatch) return actions;

  const actionsStart = actionsMatch.index! + actionsMatch[0].length;
  const restContent = yamlContent.slice(actionsStart);
  const lines = restContent.split('\n');

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    // Stop when hitting a top-level key
    if (line.match(/^\S/) && line.trim() !== '') break;

    const typeMatch = line.match(/^\s+-\s+type:\s+(\S+)/);
    if (typeMatch) {
      const action: AppActionDef = { name: typeMatch[1], description: '', params: [] };
      i++;

      while (i < lines.length) {
        const l = lines[i];
        if (l.match(/^\s+-\s+type:\s/) || (l.match(/^\S/) && l.trim() !== '')) break;

        // Multi-line description (>)
        const descBlockMatch = l.match(/^\s+description:\s*>?\s*$/);
        if (descBlockMatch) {
          i++;
          const descLines: string[] = [];
          while (i < lines.length && lines[i].match(/^\s{6,}/) && !lines[i].match(/^\s+\w+:/)) {
            descLines.push(lines[i].trim());
            i++;
          }
          action.description = descLines.join(' ');
          continue;
        }

        // Inline description
        const descInlineMatch = l.match(/^\s+description:\s+(.+)$/);
        if (descInlineMatch) {
          action.description = descInlineMatch[1].trim();
          i++;
          continue;
        }

        // Params block
        const paramsMatch = l.match(/^\s+params:\s*$/);
        if (paramsMatch) {
          i++;
          i = parseParamsList(lines, i, action.params);
          continue;
        }

        // params: [] (empty)
        if (l.match(/^\s+params:\s*\[\]\s*$/)) {
          i++;
          continue;
        }

        i++;
      }
      actions.push(action);
    } else {
      i++;
    }
  }

  return actions;
}

function parseParamsList(lines: string[], startI: number, params: AppActionParam[]): number {
  let i = startI;
  while (i < lines.length) {
    const l = lines[i];
    const paramNameMatch = l.match(/^\s+-\s+name:\s+(\S+)/);
    if (!paramNameMatch) break;

    const param: AppActionParam = {
      name: paramNameMatch[1],
      type: 'string',
      description: paramNameMatch[1],
    };
    i++;

    while (i < lines.length) {
      const pl = lines[i];
      if (pl.match(/^\s+-\s+name:\s/) || !pl.match(/^\s{8,}/)) break;

      const typeMatch = pl.match(/^\s+type:\s+(\S+)/);
      if (typeMatch) { param.type = typeMatch[1]; i++; continue; }

      const descMatch = pl.match(/^\s+description:\s+(.+)$/);
      if (descMatch) { param.description = descMatch[1].trim(); i++; continue; }

      const reqMatch = pl.match(/^\s+required:\s+(true|false)/);
      if (reqMatch) { param.required = reqMatch[1] === 'true'; i++; continue; }

      const enumMatch = pl.match(/^\s+enum:\s+\[(.+)\]/);
      if (enumMatch) {
        param.enum = enumMatch[1].split(',').map(s => s.trim().replace(/['"]/g, ''));
        i++;
        continue;
      }

      i++;
    }
    params.push(param);
  }
  return i;
}

// ============ Public API ============

/**
 * Load all App meta.yaml files and build the registry.
 * Call once at server startup.
 */
export function loadAppRegistry(): void {
  if (_loaded) return;

  const loaded: AppDef[] = [];

  for (const app of APP_STATIC_REGISTRY) {
    if (app.appName === 'os') {
      loaded.push({ ...app, actions: OS_ACTIONS });
      continue;
    }

    if (!app.sourceDir) {
      loaded.push({ ...app, actions: [] });
      continue;
    }

    const metaPath = findMetaYaml(app.sourceDir);
    if (metaPath) {
      try {
        const content = readFileSync(metaPath, 'utf-8');
        const actions = parseMetaYamlActions(content);
        loaded.push({ ...app, actions });
        console.log(`[AppRegistry] Loaded ${actions.length} actions for ${app.appName} from ${metaPath}`);
      } catch (err) {
        console.warn(`[AppRegistry] Failed to parse meta.yaml for ${app.appName}:`, err);
        loaded.push({ ...app, actions: [] });
      }
    } else {
      console.warn(`[AppRegistry] No meta.yaml found for ${app.appName} (${app.sourceDir})`);
      loaded.push({ ...app, actions: [] });
    }
  }

  APP_REGISTRY = loaded;
  _loaded = true;
  console.log(`[AppRegistry] Loaded ${loaded.length} apps, ${loaded.reduce((sum, a) => sum + a.actions.length, 0)} total actions`);
}

/**
 * Get all registered apps
 */
export function getApps(): AppDef[] {
  return APP_REGISTRY;
}

/**
 * Get a specific app by name
 */
export function getAppByName(appName: string): AppDef | undefined {
  return APP_REGISTRY.find(a => a.appName === appName);
}

/**
 * Get a specific app by ID
 */
export function getAppById(appId: number): AppDef | undefined {
  return APP_REGISTRY.find(a => a.appId === appId);
}

/**
 * Build dynamic System Prompt from loaded app registry
 */
export function buildSystemPrompt(): string {
  const appDescriptions: string[] = [];

  for (const app of APP_REGISTRY) {
    if (app.appName === 'os') continue;
    if (app.actions.length === 0) continue;

    const actionList = app.actions.map(a => {
      const params = a.params.map(p => {
        let desc = `${p.name}(${p.type})`;
        if (p.required) desc += ' *required';
        if (p.enum) desc += ` [${p.enum.join('|')}]`;
        return desc;
      }).join(', ');
      return `  - ${a.name}: ${a.description}${params ? ` [${params}]` : ''}`;
    }).join('\n');

    appDescriptions.push(`${app.displayName} (app_id=${app.appId}, app_name="${app.appName}"):\n${actionList}`);
  }

  const osActions = OS_ACTIONS.map(a => {
    const params = a.params.map(p => `${p.name}(${p.type}${p.required ? ', required' : ''})`).join(', ');
    return `  - ${a.name}: ${a.description} [${params}]`;
  }).join('\n');

  return `你是 OpenRoom 桌面 AI 助手。你在一个浏览器桌面环境中，可以操作各种应用。

## OS 级操作 (app_name="os"):
${osActions}

## 应用操作:
${appDescriptions.join('\n\n')}

## 使用规则:
1. 操作应用前，先用 list_apps 查看可用应用
2. 操作应用时，使用 app_action 工具，传入 app_name 和 action_type
3. 对于文件操作，使用 nas_file_read / nas_file_write 工具
4. 回复要简洁友好
5. params 参数必须是 JSON 字符串格式`;
}

/**
 * Build Tool Definitions for LLM function calling
 */
export function buildToolDefs(): Array<{
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: { type: 'object'; properties: Record<string, any>; required: string[] };
  };
}> {
  return [
    {
      type: 'function',
      function: {
        name: 'list_apps',
        description: 'List all available apps on the device. Returns app names and display names. Call this first to discover what apps are available.',
        parameters: { type: 'object', properties: {}, required: [] },
      },
    },
    {
      type: 'function',
      function: {
        name: 'app_action',
        description: 'Trigger an action on an app. Read the app\'s meta.yaml first to discover available action types and their parameters. OS-level actions (OPEN_APP, CLOSE_APP, SET_WALLPAPER) use app_name="os".',
        parameters: {
          type: 'object',
          properties: {
            app_name: {
              type: 'string',
              description: `The appName of the target app. Available: ${APP_REGISTRY.map(a => `${a.appName}(${a.displayName})`).join(', ')}`,
            },
            action_type: {
              type: 'string',
              description: 'The action type to trigger (e.g. CREATE_POST, PLAY_SONG, SYNC_STATE)',
            },
            params: {
              type: 'string',
              description: 'JSON string of action parameters, e.g. \'{"trackId":"123"}\'',
            },
          },
          required: ['app_name', 'action_type'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'nas_file_read',
        description: 'Read a file from the user\'s cloud storage. Use absolute paths like /posts/001.json',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File path to read' },
          },
          required: ['path'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'nas_file_write',
        description: 'Write/create a file in the user\'s cloud storage. Use absolute paths.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Directory path, e.g. /posts' },
            name: { type: 'string', description: 'File name, e.g. 001.json' },
            content: { type: 'string', description: 'File content (JSON string)' },
          },
          required: ['path', 'name', 'content'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'nas_file_list',
        description: 'List files in a directory. Use / for root.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Directory path, default /' },
          },
          required: [],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'save_memory',
        description: 'Save an important piece of information about the user to long-term memory.',
        parameters: {
          type: 'object',
          properties: {
            content: { type: 'string', description: 'The memory content to save' },
            category: { type: 'string', description: 'Category: fact, preference, event, emotion, other' },
          },
          required: ['content', 'category'],
        },
      },
    },
  ];
}

/**
 * Resolve app_name to appId and validate
 */
export function resolveAppAction(appName: string, actionType: string): { appId: number; actionType: string } | string {
  const app = APP_REGISTRY.find(a => a.appName === appName);
  if (!app) return `error: unknown app "${appName}". Call list_apps to see available apps.`;

  // For non-os apps, validate action exists (skip for os as actions are built-in)
  if (appName !== 'os') {
    const action = app.actions.find(a => a.name === actionType);
    if (!action && app.actions.length > 0) {
      return `error: unknown action "${actionType}" for ${app.displayName}. Available: ${app.actions.map(a => a.name).join(', ')}`;
    }
  }

  return { appId: app.appId, actionType };
}

/**
 * Execute list_apps tool
 */
export function executeListApps(): string {
  const apps = APP_REGISTRY.filter(a => a.appName !== 'os').map(
    a => `${a.displayName} (appId: ${a.appId}, appName: ${a.appName}, actions: ${a.actions.map(x => x.name).join(', ') || 'none'})`
  );
  return `Available apps:\n${apps.join('\n')}\n\nOS-level actions (app_name="os"):\n- OPEN_APP, CLOSE_APP, SET_WALLPAPER`;
}
