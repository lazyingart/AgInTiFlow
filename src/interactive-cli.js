import readline from "node:readline/promises";
import { emitKeypressEvents } from "node:readline";
import { stdin as input, stdout as output } from "node:process";
import { runAgent } from "./agent-runner.js";
import { loadConfig } from "./config.js";
import {
  initProject,
  listProjectSessions,
  projectPaths,
  providerKeyStatus,
  readProjectInstructions,
  renameProjectSession,
  sessionStoreOptions,
} from "./project.js";
import { normalizePackageInstallPolicy, normalizeSandboxMode } from "./command-policy.js";
import { getDockerSandboxStatus, runDockerPreflight } from "./docker-sandbox.js";
import { formatDockerSetupText, summarizeDockerSetup } from "./docker-setup.js";
import { defaultMaxStepsForProfile, normalizeTaskProfile } from "./task-profiles.js";
import { recommendedMaxStepsForTask } from "./engineering-guidance.js";
import { normalizeAuthProvider, runAuthWizard, shouldPromptForDeepSeek } from "./auth-onboarding.js";
import { SessionStore } from "./session-store.js";
import { listSkills, selectSkillsForGoal } from "./skill-library.js";
import {
  AUXILIARY_MODEL_CATALOG,
  MODEL_PROVIDER_GROUPS,
  PROVIDER_MODEL_CATALOG,
  getModelRoleDefaults,
  CODEX_CLI_DEFAULT_MODEL,
  defaultAuxiliaryModel,
  modelsForProviderGroup,
  normalizeReasoningEffort,
  reasoningEffortLabel,
} from "./model-routing.js";
import { languageLabel, resolveLanguage, t } from "./i18n.js";
import {
  formatSkillMeshStatus,
  handleSkillMeshCommand,
  loadSkillMeshConfig,
  setSkillMeshMode,
  skillMeshModeChoices,
} from "./skillmesh.js";
import { DEFAULT_SCS_MODE, normalizeScsMode } from "./scs-controller.js";
import { formatAapsResult, runAapsAction } from "./aaps-adapter.js";
import { formatInstructionTemplateList, normalizeInstructionTemplate } from "./behavior-contract.js";
import {
  applyPermissionMode,
  normalizePermissionMode,
  permissionModeDescription,
  permissionModeForApprovalCategory,
  permissionModeLabel,
} from "./permission-modes.js";
import { ensureAgintiWebApp, readWebAppPreference, stopAgintiWebApp, writeWebAppPreference } from "./web-autostart.js";
import { mcpCliCommand, formatMcpCliResult } from "./mcp/tool-bridge.js";
import { agentLinkCliCommand, formatAgentLinkCliResult } from "./agentlink.js";
import { isWrapperAvailable } from "./tool-wrappers.js";
import {
  SESSION_RUNTIME_FIELDS,
  resolveSessionRuntime,
  sessionRuntimeOverrides,
} from "./session-runtime.js";

const useColor = Boolean(input.isTTY && output.isTTY && process.env.AGINTIFLOW_NO_COLOR !== "1");
const ansi = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  faint: "\x1b[2m",
  clearLine: "\x1b[2K",
  cursorHide: "\x1b[?25l",
  cursorShow: "\x1b[?25h",
  userBg: "\x1b[48;5;24m\x1b[38;5;231m",
  agentBg: "\x1b[48;5;29m\x1b[38;5;231m",
  responseBg: "\x1b[48;5;25m\x1b[38;5;231m",
  statusBg: "\x1b[48;5;23m\x1b[38;5;231m",
  systemBg: "\x1b[48;5;236m\x1b[38;5;245m",
};
const brandPalette = ["\x1b[38;5;45m", "\x1b[38;5;81m", "\x1b[38;5;86m", "\x1b[38;5;118m", "\x1b[38;5;226m"];
const LARGE_LAUNCH_TITLE = [
  " █████╗  ██████╗ ██╗███╗   ██╗████████╗██╗    ███████╗██╗      ██████╗ ██╗    ██╗",
  "██╔══██╗██╔════╝ ██║████╗  ██║╚══██╔══╝██║    ██╔════╝██║     ██╔═══██╗██║    ██║",
  "███████║██║  ███╗██║██╔██╗ ██║   ██║   ██║    █████╗  ██║     ██║   ██║██║ █╗ ██║",
  "██╔══██║██║   ██║██║██║╚██╗██║   ██║   ██║    ██╔══╝  ██║     ██║   ██║██║███╗██║",
  "██║  ██║╚██████╔╝██║██║ ╚████║   ██║   ██║    ██║     ███████╗╚██████╔╝╚███╔███╔╝",
  "╚═╝  ╚═╝ ╚═════╝ ╚═╝╚═╝  ╚═══╝   ╚═╝   ╚═╝    ╚═╝     ╚══════╝ ╚═════╝  ╚══╝╚══╝ ",
];
const COMPACT_LAUNCH_TITLE = ["AgInTi Flow"];
const SLASH_COMMANDS = [
  "/help",
  "/status",
  "/login",
  "/auth",
  "/api",
  "/instructions",
  "/memory",
  "/auxiliary",
  "/aaps",
  "/agentlink",
  "/link",
  "/agents",
  "/mcp",
  "/new",
  "/resume",
  "/sessions",
  "/review",
  "/rename",
  "/skills",
  "/skill",
  "/skillmesh",
  "/skillsync",
  "/profile",
  "/web-search",
  "/webapp",
  "/web",
  "/web-research",
  "/deep-research",
  "/image-read",
  "/research-wrapper",
  "/scs",
  "/scouts",
  "/models",
  "/venice",
  "/route",
  "/main",
  "/spare",
  "/wrapper",
  "/routing",
  "/provider",
  "/model",
  "/safe",
  "/normal",
  "/danger",
  "/language",
  "/lang",
  "/docker",
  "/latex",
  "/installs",
  "/cwd",
  "/init",
  "/web",
  "/exit",
];

function parseInitTemplateValue(value = "") {
  const parts = String(value || "").trim().split(/\s+/).filter(Boolean);
  if (parts[0] === "template" || parts[0] === "--template" || parts[0] === "-t") return normalizeInstructionTemplate(parts[1]);
  return normalizeInstructionTemplate(parts[0] || "disciplined");
}

function dedupeAdjacentEntries(entries = []) {
  const result = [];
  for (const entry of entries) {
    const text = String(entry || "");
    if (!text.trim()) continue;
    if (result[result.length - 1] !== text) result.push(text);
  }
  return result;
}

export class ComposerHistory {
  constructor(entries = []) {
    this.entries = [];
    this.seededSources = new Map();
    this.cursor = null;
    this.draft = "";
    this.lastRecalledText = null;
    this.seed(entries);
  }

  seed(entries = []) {
    this.entries = dedupeAdjacentEntries([...this.entries, ...entries]);
    this.resetBrowsing();
  }

  seedFromChat(chat = [], sourceId = "") {
    const entries = (Array.isArray(chat) ? chat : [])
      .filter((entry) => entry?.role === "user" && entry?.content)
      .map((entry) => String(entry.content));
    const sourceKey = String(sourceId || "");
    if (!sourceKey) {
      this.seed(entries);
      return;
    }
    const previousCount = this.seededSources.get(sourceKey) || 0;
    this.seed(entries.slice(previousCount));
    this.seededSources.set(sourceKey, entries.length);
  }

  recordSubmission(text = "") {
    const value = String(text || "");
    if (value.trim() && this.entries[this.entries.length - 1] !== value) this.entries.push(value);
    this.resetBrowsing();
  }

  resetBrowsing() {
    this.cursor = null;
    this.draft = "";
    this.lastRecalledText = null;
  }

  shouldNavigate(buffer = "", direction = -1) {
    if (this.entries.length === 0) return false;
    const text = String(buffer || "");
    if (!text) return direction < 0;
    return this.cursor !== null && text === this.lastRecalledText;
  }

  navigate(buffer = "", direction = -1) {
    if (!this.shouldNavigate(buffer, direction)) return null;
    if (this.cursor === null) {
      this.cursor = this.entries.length;
      this.draft = String(buffer || "");
    }
    if (direction < 0) {
      this.cursor = Math.max(this.cursor - 1, 0);
    } else if (this.cursor < this.entries.length - 1) {
      this.cursor += 1;
    } else {
      const draft = this.draft;
      this.resetBrowsing();
      return { buffer: draft, cursor: draft.length, browsing: false };
    }
    const recalled = this.entries[this.cursor] || "";
    this.lastRecalledText = recalled;
    return { buffer: recalled, cursor: recalled.length, browsing: true };
  }
}

const promptHistory = new ComposerHistory();
let activeRunInput = null;
let activeRunController = null;
let activeRunExitAfterStop = false;
let activeRunAbortSource = "";
let activeRunForceExitTimer = null;
let cliLanguage = resolveLanguage();

function setCliLanguage(language = "") {
  cliLanguage = resolveLanguage(language || "");
  return cliLanguage;
}

function tr(key, values = {}) {
  return t(key, cliLanguage, values);
}

function color(value, ...codes) {
  if (!useColor || codes.length === 0) return String(value);
  return `${codes.join("")}${value}${ansi.reset}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function interruptForceExitMs() {
  const value = Number(process.env.AGINTI_INTERRUPT_FORCE_EXIT_MS || 8000);
  return Number.isFinite(value) && value > 0 ? value : 8000;
}

function restoreTerminalForExit() {
  try {
    if (typeof input.setRawMode === "function" && input.isRaw) input.setRawMode(false);
  } catch {
    // Terminal may already be closed.
  }
  try {
    output.write(ansi.cursorShow);
  } catch {
    // Ignore closed stdout.
  }
}

const ROLE_LABEL_WIDTH = "aginti".length;
const PROMPT_LABEL_WIDTH = "aginti>".length;

function labelText(name, { prompt = false } = {}) {
  const raw = String(name || "");
  const width = prompt || raw.endsWith(">") ? PROMPT_LABEL_WIDTH : ROLE_LABEL_WIDTH;
  const aligned = raw.endsWith(">") ? raw.padStart(width, " ") : raw.padEnd(width, " ");
  return ` ${aligned} `;
}

function label(name, bgCode) {
  return color(labelText(name), bgCode, ansi.bold);
}

function outputLine(line = "") {
  if (activeRunInput) {
    activeRunInput.printLine(String(line));
    return;
  }
  console.log(line);
}

function terminalWidth() {
  return Math.max(Number(output.columns) || 80, 40);
}

function terminalHeight() {
  return Math.max(Number(output.rows) || 24, 10);
}

function editorWidth(width = terminalWidth()) {
  return Math.max(Number(width) - 1, 39);
}

function promptViewportRows(height = terminalHeight()) {
  return Math.max(Math.min(Math.floor(Number(height) * 0.42), 10), 4);
}

function stripAnsi(value) {
  return String(value || "")
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

function terminalHyperlink(url = "", text = url) {
  if (!useColor || process.env.AGINTIFLOW_NO_HYPERLINK === "1") return String(text || "");
  const safeUrl = String(url || "").replace(/[\x00-\x1f\x7f]/g, "");
  if (!safeUrl) return String(text || "");
  return `\x1b]8;;${safeUrl}\x07${text}\x1b]8;;\x07`;
}

function linkifyTerminalUrl(line = "", url = "") {
  const visibleLine = String(line || "");
  const visibleUrl = String(url || "");
  if (!visibleLine || !visibleUrl || !visibleLine.includes(visibleUrl)) return visibleLine;
  return visibleLine.replace(visibleUrl, terminalHyperlink(visibleUrl, visibleUrl));
}

function charCellWidth(char = "") {
  const code = char.codePointAt(0);
  if (!code) return 0;
  if (code < 32 || (code >= 0x7f && code < 0xa0)) return 0;
  if (code === 0x200d || (code >= 0xfe00 && code <= 0xfe0f)) return 0;
  if (
    (code >= 0x0300 && code <= 0x036f) ||
    (code >= 0x1ab0 && code <= 0x1aff) ||
    (code >= 0x1dc0 && code <= 0x1dff) ||
    (code >= 0x20d0 && code <= 0x20ff) ||
    (code >= 0xfe20 && code <= 0xfe2f)
  ) {
    return 0;
  }
  if (
    code >= 0x1100 &&
    (code <= 0x115f ||
      code === 0x2329 ||
      code === 0x232a ||
      (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1f64f) ||
      (code >= 0x1f900 && code <= 0x1f9ff) ||
      (code >= 0x20000 && code <= 0x3fffd))
  ) {
    return 2;
  }
  return 1;
}

function stringCellWidth(value = "") {
  return [...String(value || "")].reduce((sum, char) => sum + charCellWidth(char), 0);
}

const graphemeSegmenter = (() => {
  try {
    return typeof Intl?.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
  } catch {
    return null;
  }
})();

function graphemeSegments(value = "", baseOffset = 0) {
  const text = String(value || "");
  if (!text) return [];
  if (graphemeSegmenter) {
    return [...graphemeSegmenter.segment(text)].map((item) => ({
      text: item.segment,
      start: baseOffset + item.index,
      end: baseOffset + item.index + item.segment.length,
      width: stringCellWidth(item.segment),
    }));
  }
  const result = [];
  let offset = 0;
  for (const char of text) {
    result.push({
      text: char,
      start: baseOffset + offset,
      end: baseOffset + offset + char.length,
      width: stringCellWidth(char),
    });
    offset += char.length;
  }
  return result;
}

function normalizeCursorBoundary(buffer = "", cursor = 0) {
  const safeBuffer = String(buffer || "");
  const safeCursor = clamp(Number(cursor) || 0, 0, safeBuffer.length);
  for (const segment of graphemeSegments(safeBuffer)) {
    if (safeCursor <= segment.start) return segment.start;
    if (safeCursor < segment.end) return segment.start;
  }
  return safeCursor;
}

function previousGraphemeBoundary(buffer = "", cursor = 0) {
  const safeBuffer = String(buffer || "");
  const safeCursor = clamp(Number(cursor) || 0, 0, safeBuffer.length);
  let previous = 0;
  for (const segment of graphemeSegments(safeBuffer)) {
    if (segment.end >= safeCursor) return segment.start;
    previous = segment.start;
  }
  return safeCursor > 0 ? previous : 0;
}

function nextGraphemeBoundary(buffer = "", cursor = 0) {
  const safeBuffer = String(buffer || "");
  const safeCursor = clamp(Number(cursor) || 0, 0, safeBuffer.length);
  for (const segment of graphemeSegments(safeBuffer)) {
    if (segment.end > safeCursor) return segment.end;
  }
  return safeBuffer.length;
}

function takeCellWidthChunk(text = "", startOffset = 0, maxCells = 1) {
  let used = 0;
  let chunk = "";
  let endOffset = startOffset;
  for (const segment of graphemeSegments(String(text || "").slice(startOffset), startOffset)) {
    const next = used + segment.width;
    if (chunk && next > maxCells) break;
    if (!chunk && segment.width > maxCells && maxCells > 0) {
      chunk += segment.text;
      endOffset = segment.end;
      used = next;
      break;
    }
    if (next > maxCells) break;
    chunk += segment.text;
    endOffset = segment.end;
    used = next;
  }
  return { text: chunk, endOffset, cellWidth: used };
}

function rowCellOffset(buffer = "", row = {}, cursor = 0) {
  const safeCursor = clamp(Number(cursor) || 0, row.start || 0, row.end || 0);
  return stringCellWidth(String(buffer || "").slice(row.start || 0, safeCursor));
}

function cursorForRowCellColumn(buffer = "", row = {}, column = 0) {
  const target = Math.max(Number(column) || 0, 0);
  let used = 0;
  let best = row.start || 0;
  for (const segment of graphemeSegments(String(buffer || "").slice(row.start || 0, row.end || 0), row.start || 0)) {
    const next = used + segment.width;
    if (next > target) return segment.start;
    best = segment.end;
    if (next === target) return best;
    used = next;
  }
  return best;
}

function sliceToVisualWidth(value = "", width = 0) {
  let used = 0;
  let result = "";
  for (const segment of graphemeSegments(value)) {
    const next = used + segment.width;
    if (next > width) break;
    result += segment.text;
    used = next;
  }
  return result;
}

function visualLength(value) {
  return stringCellWidth(stripAnsi(value));
}

function padVisible(value, width) {
  const padding = Math.max(width - visualLength(value), 0);
  return `${value}${" ".repeat(padding)}`;
}

function panelLine(content = "", bgCode = ansi.systemBg, width = editorWidth()) {
  const raw = String(content || "");
  const safeContent = visualLength(raw) > width ? sliceToVisualWidth(stripAnsi(raw), width) : raw;
  if (!useColor) return padVisible(safeContent, width);
  const padded = padVisible(safeContent, width).replaceAll(ansi.reset, `${ansi.reset}${bgCode}`);
  return `${bgCode}${padded}${ansi.reset}`;
}

function userPrompt() {
  return `\n${label("user>", ansi.userBg)} ${color("|", ansi.userBg)} `;
}

function commandCompleter(line = "") {
  const trimmed = String(line || "");
  if (!trimmed.startsWith("/")) return [[], trimmed];
  const hits = SLASH_COMMANDS.filter((command) => command.startsWith(trimmed));
  return [hits.length > 0 ? hits : SLASH_COMMANDS, trimmed];
}

function promptGutter() {
  const visible = stripAnsi(userPrompt()).replace(/^\n/, "").length;
  return " ".repeat(Math.max(visible - 2, 0)) + `${color("|", ansi.userBg)} `;
}

function commandSuggestions(line = "") {
  const trimmed = String(line || "");
  if (!trimmed.startsWith("/") || /\s/.test(trimmed)) return [];
  if (SLASH_COMMANDS.includes(trimmed)) return [trimmed];
  return SLASH_COMMANDS.filter((command) => command.startsWith(trimmed)).slice(0, 8);
}

function renderSuggestionList(suggestions = [], selectedIndex = 0) {
  return suggestions
    .map((suggestion, index) => {
      const active = index === selectedIndex;
      if (!active) return suggestion;
      return useColor ? color(suggestion, ansi.userBg, ansi.bold) : `>${suggestion}`;
    })
    .join("  ");
}

function resolveSlashCommand(command = "") {
  const raw = String(command || "").trim();
  if (!raw) return raw;
  const slashCommand = `/${raw}`;
  if (SLASH_COMMANDS.includes(slashCommand)) return raw;
  const suggestion = SLASH_COMMANDS.find((candidate) => candidate.startsWith(slashCommand));
  return suggestion ? suggestion.slice(1) : raw;
}

export function canonicalSlashPromptBuffer(value = "") {
  const text = String(value || "");
  const trimmed = text.trim();
  if (!trimmed.startsWith("/") || /\s/.test(trimmed)) return text;
  const raw = trimmed.slice(1);
  const resolved = resolveSlashCommand(raw);
  return resolved === raw ? text : `/${resolved}`;
}

export function shouldIgnorePromptSubmission(value = "") {
  return canonicalSlashPromptBuffer(value).trim().length === 0;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function compactLine(value = "", limit = 96) {
  const text = stripAnsi(String(value || "").replace(/\s+/g, " ").trim());
  return visualLength(text) <= limit ? text : `${sliceToVisualWidth(text, Math.max(limit - 1, 1))}…`;
}

export function formatElapsedDuration(ms = 0) {
  const totalSeconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  const two = (value) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds)}` : `${two(minutes)}:${two(seconds)}`;
}

function wrapTextLine(value = "", width = 72) {
  const text = stripAnsi(String(value || ""));
  if (text.length <= width) return [text];
  const chunks = [];
  let remaining = text;
  while (remaining.length > width) {
    let splitAt = remaining.lastIndexOf(" ", width);
    if (splitAt < Math.floor(width * 0.45)) splitAt = width;
    chunks.push(remaining.slice(0, splitAt).trimEnd());
    remaining = remaining.slice(splitAt).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export function stripMarkdown(text) {
  const unwrapped = unwrapRenderableMarkdownFence(text);
  const lines = String(unwrapped || "").split(/\r?\n/);
  let inFence = false;
  let diffContext = 0;
  const rendered = [];

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index];
    let line = rawLine;
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      if (inFence) {
        const language = line.replace(/^\s*```/, "").trim();
        rendered.push(color(language ? `code ${language}` : "code", ansi.dim));
      }
      continue;
    }

    if (/^\s*Diff:\s*$/i.test(line)) diffContext = 80;
    const patchLine = renderPatchLine(line, { active: diffContext > 0 || inFence });
    if (patchLine) {
      rendered.push(patchLine);
      diffContext = 80;
      continue;
    }
    if (diffContext > 0) diffContext -= 1;

    if (!inFence) {
      if (/^\s*[-*_]{3,}\s*$/.test(line)) {
        rendered.push(color("-".repeat(42), ansi.dim));
        continue;
      }
      const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+)$/);
      if (heading) {
        rendered.push(color(heading[2].replace(/\s+#*$/, ""), ansi.bold, ansi.cyan));
        continue;
      }
      if (/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)) {
        continue;
      }
      const table = parseMarkdownTable(lines, index);
      if (table) {
        rendered.push(...renderMarkdownTable(table));
        index += table.rawLineCount - 1;
        continue;
      }
      line = line.replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)");
      line = line.replace(/\*\*([^*]+)\*\*/g, (_, value) => color(value, ansi.bold));
      line = line.replace(/__([^_]+)__/g, (_, value) => color(value, ansi.bold));
      line = line.replace(/(^|[^\w])\*([^*\n]+)\*/g, "$1$2");
      line = line.replace(/(^|[^\w])_([^_\n]+)_/g, "$1$2");
      line = line.replace(/`([^`]+)`/g, (_, value) => color(value, ansi.yellow));
      line = line.replace(/^(\s*)[-*+]\s+/, "$1- ");
      line = line.replace(/^\s*>\s?(.+)$/, (_, value) => color(`| ${value}`, ansi.dim));
    } else {
      line = color(`  ${line}`, ansi.yellow);
    }

    rendered.push(line);
  }

  return rendered.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
}

function unwrapRenderableMarkdownFence(text = "") {
  const raw = String(text || "");
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:markdown|md)\s*\n([\s\S]*?)\n```\s*$/i);
  return match ? match[1] : raw;
}

function renderPatchLine(line = "", { active = false } = {}) {
  const value = String(line || "");
  if (/^diff --git\s+/.test(value)) return color(value, ansi.bold, ansi.cyan);
  if (/^@@\s+/.test(value)) return color(value, ansi.cyan);
  if (/^---\s+a\//.test(value)) return color(value, ansi.red);
  if (/^\+\+\+\s+b\//.test(value)) return color(value, ansi.green);
  if (active && /^\+(?!\+\+)/.test(value)) return color(value, ansi.green);
  if (active && /^-(?!--)/.test(value)) return color(value, ansi.red);
  return "";
}

function splitMarkdownTableRow(line = "") {
  const trimmed = String(line || "").trim();
  if (!trimmed.includes("|")) return null;
  const normalized = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  const cells = normalized.split("|").map((cell) => cell.trim());
  return cells.length >= 2 ? cells : null;
}

function isMarkdownTableSeparator(line = "") {
  const cells = splitMarkdownTableRow(line);
  return Boolean(cells?.length) && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function parseMarkdownTable(lines, startIndex) {
  const header = splitMarkdownTableRow(lines[startIndex]);
  if (!header || !isMarkdownTableSeparator(lines[startIndex + 1] || "")) return null;
  const rows = [];
  let index = startIndex + 2;
  while (index < lines.length) {
    const row = splitMarkdownTableRow(lines[index]);
    if (!row) break;
    rows.push(row);
    index += 1;
  }
  return {
    header,
    rows,
    rawLineCount: Math.max(index - startIndex, 2),
  };
}

function renderMarkdownTable(table) {
  const allRows = [table.header, ...table.rows];
  const columnCount = Math.max(...allRows.map((row) => row.length));
  const widths = Array.from({ length: columnCount }, (_unused, column) =>
    Math.min(
      Math.max(
        ...allRows.map((row) => visualLength(stripMarkdownInline(row[column] || ""))),
        3
      ),
      36
    )
  );
  const formatRow = (row, header = false) =>
    widths
      .map((width, column) => {
        const value = stripMarkdownInline(row[column] || "");
        return padVisible(value, width);
      })
      .join(color("  │  ", ansi.dim));
  const separator = widths.map((width) => "─".repeat(width)).join(color("──┼──", ansi.dim));
  return [
    color(formatRow(table.header, true), ansi.bold, ansi.cyan),
    color(separator, ansi.dim),
    ...table.rows.map((row) => formatRow(row)),
  ];
}

function stripMarkdownInline(value = "") {
  return String(value)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    .replace(/\*\*([^*]+)\*\*/g, (_, text) => color(text, ansi.bold))
    .replace(
      /(^|[^\w])__([^_\n]+)__($|[^\w])/g,
      (_, before, text, after) => `${before}${color(text, ansi.bold)}${after}`
    )
    .replace(/`([^`]+)`/g, (_, text) => color(text, ansi.yellow))
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/(^|[^\w])\*([^*\n]+)\*($|[^\w])/g, "$1$2$3")
    .replace(/(^|[^\w])_([^_\n]+)_($|[^\w])/g, "$1$2$3");
}

function rolePrefix(name, bgCode) {
  return `${label(name, bgCode)} ${color("|", bgCode)} `;
}

function responsePrefix() {
  return `${color(" | ", ansi.responseBg)} `;
}

function printWrapped(prefix, text, { stripCode = "" } = {}) {
  const rendered = stripMarkdown(text);
  const lines = rendered.split("\n");
  const visible = stripAnsi(prefix).length;
  const gutter = `${" ".repeat(Math.max(visible - 2, 0))}${stripCode ? color("|", stripCode) : "|"} `;
  outputLine(`${prefix}${lines[0] || ""}`);
  for (const line of lines.slice(1)) {
    outputLine(`${gutter}${line}`);
  }
}

function printAgentMessage(text) {
  outputLine(label("aginti>", ansi.agentBg).trimEnd());
  const rendered = stripMarkdown(text);
  const lines = rendered.split("\n");
  for (const line of lines) outputLine(`${responsePrefix()}${line}`);
}

export function formatWorkspaceChange(change = {}) {
  const toolName = String(change.toolName || change.action || "change");
  const path = String(change.path || "");
  const summary = [
    toolName,
    path,
    change.created ? "created" : "",
    change.beforeHash ? `before=${String(change.beforeHash).slice(0, 8)}` : "before=new",
    change.afterHash ? `after=${String(change.afterHash).slice(0, 8)}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const diff = String(change.diff || "").trim();
  const renderedDiff = diff ? stripMarkdown(`Diff:\n${diff}`).split("\n") : [];
  return {
    label: toolName === "apply_patch" || toolName.startsWith("apply_patch") ? "patch" : "write",
    summary,
    lines: renderedDiff,
  };
}

function embeddedWorkspaceChangesFromText(value = "") {
  const lines = String(value || "").split(/\r?\n/);
  const changes = [];
  let currentTool = "";

  for (let index = 0; index < lines.length; index += 1) {
    const toolMatch = lines[index].match(/^\s*Tool:\s*(.+?)\s*$/i);
    if (toolMatch) {
      currentTool = toolMatch[1].trim();
      continue;
    }

    const pathMatch = lines[index].match(/^\s*Path:\s*(.+?)\s*$/i);
    if (!pathMatch) continue;

    let cursor = index + 1;
    while (cursor < lines.length && !/^\s*Diff:\s*$/i.test(lines[cursor]) && !/^\s*(?:Tool|Path):\s*/i.test(lines[cursor])) {
      cursor += 1;
    }
    if (!/^\s*Diff:\s*$/i.test(lines[cursor] || "")) continue;

    const diffLines = [];
    cursor += 1;
    while (cursor < lines.length) {
      if (diffLines.length && /^\s*(?:Tool|Path):\s*/i.test(lines[cursor])) break;
      if (
        diffLines.length &&
        /^\s*(?:Output:|No command output|Blocked by guardrail\.|Mock run complete\.)/i.test(lines[cursor]) &&
        !/^[-+@ ]/.test(lines[cursor])
      ) {
        break;
      }
      diffLines.push(lines[cursor]);
      cursor += 1;
    }
    while (diffLines.length && !diffLines[diffLines.length - 1].trim()) diffLines.pop();
    if (diffLines.length) {
      changes.push({
        toolName: currentTool || "write_file",
        path: pathMatch[1].trim(),
        diff: diffLines.join("\n"),
      });
      index = Math.max(index, cursor - 1);
    }
  }

  return changes;
}

function embeddedWorkspaceSummary(value = "") {
  const summary = [];
  let skippingDiff = false;
  for (const line of String(value || "").split(/\r?\n/)) {
    if (/^\s*Diff:\s*$/i.test(line)) {
      skippingDiff = true;
      continue;
    }
    if (skippingDiff && /^\s*(?:Tool|Path):\s*/i.test(line)) skippingDiff = false;
    if (skippingDiff) continue;
    if (/^\s*Path:\s*/i.test(line)) continue;
    summary.push(line);
  }
  return summary.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function normalizedTimelineText(value = "") {
  return String(value || "").replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function timelineTextFingerprint(value = "") {
  return normalizedTimelineText(value).replace(/\s+/g, " ").trim();
}

function workspaceChangeFingerprint(change = {}) {
  const pathKey = String(change.path || change.args?.path || "").replace(/\\/g, "/").trim();
  const diffKey = normalizedTimelineText(change.diff || "");
  return pathKey || diffKey ? `${pathKey}\n${diffKey}` : "";
}

function eventWorkspaceChangeFingerprint(event = {}) {
  const data = event.data || {};
  if (event.type === "file.changed") return workspaceChangeFingerprint(data);
  if ((event.type === "tool.completed" || event.type === "tool.failed") && data.diff) return workspaceChangeFingerprint(data);
  return "";
}

function eventWorkspaceChangePath(event = {}) {
  const data = event.data || {};
  if (event.type !== "file.changed" && !data.diff) return "";
  return String(data.path || data.args?.path || "").replace(/\\/g, "/").trim();
}

function toolLifecycleKey(event = {}) {
  const data = event.data || {};
  const args = data.args || {};
  const focusedArgs = {
    path: args.path || args.file || data.path || "",
    command: args.command || data.command || "",
    title: args.title || data.title || "",
    kind: args.kind || data.kind || "",
    query: args.query || args.q || "",
    url: args.url || data.url || "",
  };
  return `${data.toolName || ""}:${JSON.stringify(focusedArgs)}`;
}

function printWorkspaceChange(change = {}) {
  if (!change?.diff) return;
  const formatted = formatWorkspaceChange(change);
  const bg = formatted.label === "patch" ? ansi.magenta : ansi.systemBg;
  outputLine(`${label(formatted.label, bg)} ${compactLine(formatted.summary, 92)}`);
  const gutter = `${color(" | ", bg)} `;
  for (const line of formatted.lines) outputLine(`${gutter}${line}`);
}

function printEmbeddedWorkspaceResult(result = "", { labelName = "finish", time = "", bg = ansi.systemBg, includeDiffs = true } = {}) {
  const changes = embeddedWorkspaceChangesFromText(result);
  if (changes.length === 0) return false;
  const summary = embeddedWorkspaceSummary(result);
  if (summary) printHistoryBlock(labelName, summary, { time, bg });
  if (includeDiffs) {
    for (const change of changes) printWorkspaceChange(change);
  }
  return true;
}

function printPreviewBlock(role, text, { time = "", bg = ansi.systemBg, maxLines = 5 } = {}) {
  const header = [label(role, bg).trimEnd(), time ? color(time, ansi.dim) : ""].filter(Boolean).join(" ");
  outputLine(header);
  const width = Math.max(terminalWidth() - 8, 38);
  const rendered = stripMarkdown(text)
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line, index, all) => line.trim() || (index > 0 && index < all.length - 1));
  const wrapped = rendered.flatMap((line) => wrapTextLine(line || " ", width)).slice(0, maxLines);
  const truncated = rendered.flatMap((line) => wrapTextLine(line || " ", width)).length > maxLines;
  for (const [index, line] of (wrapped.length ? wrapped : ["(empty)"]).entries()) {
    const suffix = truncated && index === wrapped.length - 1 ? " …" : "";
    outputLine(`${color(" | ", bg)} ${line}${suffix}`);
  }
}

function printHistoryBlock(role, text, { time = "", bg = ansi.systemBg } = {}) {
  const header = [label(role, bg).trimEnd(), time ? color(time, ansi.dim) : ""].filter(Boolean).join(" ");
  outputLine(header);
  const width = Math.max(terminalWidth() - 8, 38);
  const rendered = stripMarkdown(text)
    .split(/\r?\n/)
    .map((line) => line.trimEnd());
  const lines = rendered.length ? rendered : ["(empty)"];
  for (const line of lines) {
    const wrapped = wrapTextLine(line || " ", width);
    for (const wrappedLine of wrapped) outputLine(`${color(" | ", bg)} ${wrappedLine}`);
  }
}

function printSystemLine(text) {
  if (!String(text || "").trim()) {
    outputLine("");
    return;
  }
  outputLine(`${label("state", ansi.systemBg)} ${color(text, ansi.dim)}`);
}

function outputStats(value = "") {
  const text = String(value || "");
  return {
    bytes: Buffer.byteLength(text, "utf8"),
    lines: text ? text.split(/\r?\n/).length : 0,
  };
}

function outputPreview(value = "", maxLines = 12) {
  const lines = String(value || "")
    .split(/\r?\n/)
    .filter((line, index, all) => line.trim() || index < all.length - 1);
  const shown = lines.slice(0, maxLines);
  const hidden = Math.max(lines.length - shown.length, 0);
  return { shown, hidden, total: lines.length };
}

function printCommandOutputLog(data = {}) {
  const command = String(data.command || "").trim();
  const stdout = String(data.stdout || "");
  const stderr = String(data.stderr || "");
  const isGit = /^git\b/.test(command);
  const failed = Boolean(data.error || stderr || data.blocked);
  if (!isGit && !failed) return;

  const stdoutStats = outputStats(stdout);
  const stderrStats = outputStats(stderr);
  const policy = data.commandPolicy?.category ? ` ${data.commandPolicy.category}` : "";
  outputLine(
    `${label("shell", ansi.systemBg)} ${compactLine(command || "(command)", 86)}${policy} stdout=${stdoutStats.lines} stderr=${stderrStats.lines}`
  );

  for (const [name, value] of [
    ["stdout", stdout],
    ["stderr", stderr],
  ]) {
    if (!value) continue;
    const preview = outputPreview(value, 12);
    outputLine(`${color(" | ", ansi.systemBg)} ${name}`);
    for (const line of preview.shown) outputLine(`${color(" | ", ansi.systemBg)} ${line}`);
    if (preview.hidden > 0) outputLine(`${color(" | ", ansi.systemBg)} ... ${preview.hidden} more line(s) folded`);
  }
  if (data.permissionAdvice) {
    const advice = data.permissionAdvice;
    outputLine(`${label("perm", ansi.red)} ${compactLine(advice.summary || advice.reason || "Permission advice available.", 104)}`);
    if (advice.suggestedCommand) outputLine(`${color(" | ", ansi.red)} rerun: ${compactLine(advice.suggestedCommand, 120)}`);
    if (advice.trustedHostCommand) outputLine(`${color(" | ", ansi.red)} host: ${compactLine(advice.trustedHostCommand, 120)}`);
  }
  if (data.diagnosticHint) {
    outputLine(`${label("hint", ansi.yellow)} ${compactLine(data.diagnosticHint, 112)}`);
  }
}

function printHeading(text) {
  outputLine(color(stripMarkdown(text), ansi.bold, ansi.cyan));
}

function shimmerText(text, frame) {
  if (!useColor) return text;
  return [...text]
    .map((char, index) => {
      if (char === " ") return char;
      const code = brandPalette[(index + frame) % brandPalette.length];
      return `${code}${ansi.bold}${char}${ansi.reset}`;
    })
    .join("");
}

function centerLine(value, width) {
  const text = String(value || "");
  return `${" ".repeat(Math.max(Math.floor((width - visualLength(text)) / 2), 0))}${text}`;
}

function launchTitleLines(contentWidth) {
  const largeWidth = Math.max(...LARGE_LAUNCH_TITLE.map((line) => visualLength(line)));
  return largeWidth <= contentWidth ? LARGE_LAUNCH_TITLE : COMPACT_LAUNCH_TITLE;
}

export function buildLaunchHeaderLines({
  packageVersion = "",
  frame = 2,
  width = terminalWidth(),
  animated = true,
  language = cliLanguage,
  webAppUrl = "",
  webAppNotice = "",
} = {}) {
  const subtitle = t("launchSubtitle", language);
  const credit = t("launchCredit", language);
  const webappLine = webAppUrl ? `webapp: ${webAppUrl}` : webAppNotice;
  const tagline = webappLine || t("launchTagline", language);
  const version = packageVersion ? `v${packageVersion}` : "";
  const terminalColumns = Math.max(Number(width) || 80, 50);
  const contentWidth = Math.min(Math.max(terminalColumns - 8, 58), 112);
  const titleLines = launchTitleLines(contentWidth).map((line, index) => centerLine(animated ? shimmerText(line, frame + index) : line, contentWidth));
  const borderWidth = contentWidth + 2;
  const border = "\x1b[38;5;45m";
  const top = color(`╭${"─".repeat(borderWidth)}╮`, border);
  const mid = color(`├${"─".repeat(borderWidth)}┤`, border);
  const bottom = color(`╰${"─".repeat(borderWidth)}╯`, border);
  const row = (content = "", code = "") => `${color("│", border)} ${code ? color(padVisible(content, contentWidth), code) : padVisible(content, contentWidth)} ${color("│", border)}`;
  const versionLine = version ? centerLine(color(version, ansi.dim), contentWidth) : "";
  const boxLines = [
    top,
    ...titleLines.map((line) => row(line)),
    versionLine ? row(versionLine) : "",
    row(centerLine(subtitle, contentWidth), ansi.dim),
    row(centerLine(credit, contentWidth), ansi.dim),
    tagline ? mid : "",
    tagline
      ? row(centerLine(linkifyTerminalUrl(compactLine(tagline, contentWidth), webAppUrl), contentWidth), webAppUrl ? ansi.cyan : ansi.yellow)
      : "",
    bottom,
  ].filter(Boolean);
  const indent = " ".repeat(Math.max(Math.floor((terminalColumns - Math.max(...boxLines.map((line) => visualLength(line)))) / 2), 0));
  return boxLines.map((line) => `${indent}${line}`);
}

async function renderLaunchHeader(packageVersion = "", language = cliLanguage, webAppUrl = "", webAppNotice = "") {
  if (!useColor || process.env.AGINTIFLOW_NO_ANIMATION === "1") {
    console.log(buildLaunchHeaderLines({ packageVersion, animated: false, language, webAppUrl, webAppNotice }).join("\n"));
    return;
  }

  const topPadding = Math.min(Math.max(Math.floor((terminalHeight() - 28) / 8), 0), 2);
  const paddingLines = Array.from({ length: topPadding }, () => "");
  let previousLineCount = 0;
  output.write(ansi.cursorHide);
  for (let frame = 0; frame < 18; frame += 1) {
    const lines = [...paddingLines, ...buildLaunchHeaderLines({ packageVersion, frame, animated: true, language, webAppUrl, webAppNotice })];
    if (previousLineCount > 0) output.write(`\x1b[${previousLineCount}A`);
    output.write(lines.map((line) => `\r${ansi.clearLine}${line}`).join("\n"));
    output.write("\n");
    previousLineCount = lines.length;
    await sleep(32);
  }
  output.write(ansi.cursorShow);
}

function printHelp() {
  const command = (name, detail, key) => `${name.padEnd(28)} ${tr(key) || detail}`;
  printAgentMessage(
    [
      tr("helpTitle"),
      `  ${command("/help", "Show this help.", "helpHelp")}`,
      `  ${command("/status", "Show active route, workspace, sandbox, and session.", "helpStatus")}`,
      `  ${command("/login [deepseek|openai|openrouter|qwen|venice|grsai]", "Pick, paste, and save account-wide API keys.", "helpLogin")}`,
      `  ${command("/auth [deepseek|openai|openrouter|qwen|venice|grsai]", "Alias for /login.", "helpLogin")}`,
      `  ${command("/instructions", "Show AGINTI.md project instructions status.", "helpInstructions")}`,
      `  ${command("/memory", "Alias for /instructions.", "helpInstructions")}`,
      "  /api [codex|claude]   Open a personal API text chat.",
      `  ${command("/models", "Show route/main/spare/wrapper/auxiliary model roles.", "helpModels")}`,
      `  ${command("/venice [off|model]", "Pick Venice route/main models, or restore LocalLLM defaults.", "helpVenice")}`,
      `  ${command("/route [mode|provider/model]", "Open route selector, or set routing/fast route model.", "helpRoute")}`,
      `  ${command("/model [provider/model]", "Open main-model selector, or set the active/main model.", "helpModel")}`,
      `  ${command("/spare [provider/model] [reasoning]", "Open spare selector, or set e.g. /spare openai/gpt-5.4 medium.", "helpSpare")}`,
      `  ${command("/wrapper [on|off|codex model reasoning]", "Configure optional external wrapper.", "helpWrapper")}`,
      `  ${command("/auxiliary [status|grsai|venice|model [provider/model]|on|off|image]", "Manage optional auxiliary skills, including image generation.", "helpAuxiliary")}`,
      `  ${command("/aaps [status|init|files|validate|compile|check|run]", "Manage AAPS workflows through the optional @lazyingart/aaps adapter.", "helpAaps")}`,
      `  ${command("/link [status|peers|boards|send|claim|evidence]", "Coordinate with other AgInTi sessions through AgentLink.", "helpAgentLink")}`,
      `  ${command("/mcp [status|tools|call]", "Inspect or call configured MCP servers through the guarded bridge.", "helpMcp")}`,
      `  ${command("/new", "Start a fresh session on the next message.", "helpNew")}`,
      `  ${command("/resume <session-id>", "Continue a saved session.", "helpResume")}`,
      `  ${command("/review [focus]", "Run a bounded repo/diff review with controlled context gathering.", "helpReview")}`,
      `  ${command("/rename [title|auto]", "Rename the current session.", "helpRename")}`,
      `  ${command("/sessions", "List recent sessions in this project.", "helpSessions")}`,
      `  ${command("/skills [query]", "List Markdown skills selected for a topic.", "helpSkills")}`,
      `  ${command("/skillmesh [status|off|record|share|sync]", "Manage strict reviewed skill sharing.", "helpSkillMesh")}`,
      `  ${command("/profile <name>", "Set task profile, e.g. code, website, latex, maintenance.", "helpProfile")}`,
      `  ${command("/webapp [port|start|stop|restart|reuse|enable|disable|status]", "Start, reuse, stop, restart, or configure the local webapp.", "helpWebapp")}`,
      `  ${command("/web-search on|off", "Enable or disable the web_search tool.", "helpWebSearch")}`,
      `  ${command("/web-research <query>", "Run a sourced web_research turn with persisted evidence.", "helpWebSearch")}`,
      `  ${command("/deep-research [quick|standard|deep] <query>", "Run resumable multi-source research with citation auditing.", "helpWebSearch")}`,
      `  ${command("/image-read [--codex|--openai] <path> [question]", "Run read_image on a workspace screenshot/image.", "helpWebSearch")}`,
      `  ${command("/research-wrapper [on|off|model reasoning]", "Configure strict JSON wrapper research, default gpt-5.4-mini medium.", "helpWrapper")}`,
      `  ${command("/scs [on|auto|off|status]", "Toggle Student-Committee-Supervisor gated execution.", "helpEnableScs")}`,
      `  ${command("/scouts on|off|<1-10>", "Enable parallel DeepSeek scouts and set scout count.", "helpScouts")}`,
      `  ${command("/routing <mode>", "Set routing: smart, fast, complex, manual.", "helpRouting")}`,
      `  ${command("/provider [name]", "Open provider selector, or set localllm/deepseek/openai/openrouter/qwen/venice/mock.", "helpProvider")}`,
      `  ${command("/safe | /normal | /danger", "Switch permission posture for this session.", "helpPermissionMode")}`,
      `  ${command("/docker [status|setup|on|off]", "Inspect or prepare the Docker sandbox/toolchain.", "helpDocker")}`,
      `  ${command("/latex on", "Use the LaTeX/PDF profile in Docker with a larger step budget.", "helpLatex")}`,
      `  ${command("/installs block|prompt|allow", "Set package install policy.", "helpInstalls")}`,
      `  ${command("/cwd <path>", "Change command workspace.", "helpCwd")}`,
      `  ${command("/language [auto|en|ja|zh-Hans|zh-Hant|ko|fr|es|ar|vi|de|ru]", "Set CLI language.", "helpLanguage")}`,
      `  ${command("/exit", "Quit.", "helpExit")}`,
      "",
      tr("helpNormalRequest"),
      tr("helpAutocomplete"),
      tr("helpQueue"),
      tr("helpEditQueue"),
      tr("helpEsc"),
    ].join("\n")
  );
}

function logicalLinesWithOffsets(buffer = "") {
  const lines = String(buffer).split("\n");
  let offset = 0;
  return lines.map((line, index) => {
    const start = offset;
    const end = start + line.length;
    offset = end + 1;
    return {
      text: line,
      start,
      end,
      hasNewline: index < lines.length - 1,
    };
  });
}

function promptVisibleWindow(rows, cursorRow, height = terminalHeight()) {
  const maxRows = promptViewportRows(height);
  if (rows.length <= maxRows) {
    return { start: 0, end: rows.length, topHidden: 0, bottomHidden: 0 };
  }
  const half = Math.floor(maxRows / 2);
  const start = clamp(cursorRow - half, 0, rows.length - maxRows);
  const end = start + maxRows;
  return {
    start,
    end,
    topHidden: start,
    bottomHidden: rows.length - end,
  };
}

export function buildPromptLayout(buffer = "", cursor = 0, width = terminalWidth(), height = terminalHeight(), options = {}) {
  const safeBuffer = String(buffer || "");
  const safeCursor = normalizeCursorBoundary(safeBuffer, cursor);
  const lineWidth = editorWidth(width);
  const firstPrefix = labelText("user>", { prompt: true });
  const nextPrefix = labelText("...", { prompt: true });
  const firstInnerWidth = Math.max(lineWidth - firstPrefix.length, 8);
  const nextInnerWidth = Math.max(lineWidth - nextPrefix.length, 8);
  const rows = [];

  for (const [lineIndex, line] of logicalLinesWithOffsets(safeBuffer).entries()) {
    let localOffset = 0;
    const text = line.text;
    if (!text) {
      rows.push({
        prefix: lineIndex === 0 ? firstPrefix : nextPrefix,
        text: "",
        start: line.start,
        end: line.start,
        innerWidth: lineIndex === 0 ? firstInnerWidth : nextInnerWidth,
        lineStart: line.start,
        lineEnd: line.end,
        hasNewline: line.hasNewline,
      });
      continue;
    }

    while (localOffset < text.length) {
      const prefix = lineIndex === 0 && localOffset === 0 ? firstPrefix : nextPrefix;
      const innerWidth = prefix === firstPrefix ? firstInnerWidth : nextInnerWidth;
      const chunk = takeCellWidthChunk(text, localOffset, innerWidth);
      rows.push({
        prefix,
        text: chunk.text,
        start: line.start + localOffset,
        end: line.start + chunk.endOffset,
        textCellWidth: chunk.cellWidth,
        innerWidth,
        lineStart: line.start,
        lineEnd: line.end,
        hasNewline: line.hasNewline,
      });
      localOffset = chunk.endOffset;
    }
  }

  if (rows.length === 0) {
    rows.push({
      prefix: firstPrefix,
      text: "",
      start: 0,
      end: 0,
      innerWidth: firstInnerWidth,
      lineStart: 0,
      lineEnd: 0,
      hasNewline: false,
    });
  }

  const last = rows[rows.length - 1];
  if (safeCursor === safeBuffer.length && last.end === safeCursor && (last.textCellWidth || stringCellWidth(last.text)) >= last.innerWidth) {
    rows.push({
      prefix: nextPrefix,
      text: "",
      start: safeCursor,
      end: safeCursor,
      innerWidth: nextInnerWidth,
      lineStart: safeCursor,
      lineEnd: safeCursor,
      hasNewline: false,
    });
  }

  let cursorRow = rows.length - 1;
  let cursorColumn = rows[cursorRow].prefix.length;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const next = rows[index + 1];
    if (safeCursor < row.end) {
      cursorRow = index;
      cursorColumn = stringCellWidth(row.prefix) + rowCellOffset(safeBuffer, row, safeCursor);
      break;
    }
    if (safeCursor === row.end) {
      if (next && next.start === safeCursor && (row.textCellWidth || stringCellWidth(row.text)) >= row.innerWidth) continue;
      cursorRow = index;
      cursorColumn = stringCellWidth(row.prefix) + rowCellOffset(safeBuffer, row, safeCursor);
      break;
    }
  }

  const suggestions = Array.isArray(options.suggestions)
    ? options.suggestions
    : commandSuggestions(safeBuffer.split("\n")[0] || "");
  const suggestionIndex = clamp(Number(options.suggestionIndex) || 0, 0, Math.max(suggestions.length - 1, 0));
  const emptyHint = t("promptEmpty", options.language || cliLanguage);
  const visible = promptVisibleWindow(rows, cursorRow, height);
  const renderedRows = [];
  let renderedCursorRow = cursorRow - visible.start;
  const useInputPadding = options.inputPadding !== false && height >= 10;

  if (options.statusLine) {
    renderedRows.push(panelLine(`${labelText("run", { prompt: true })}${compactLine(options.statusLine, lineWidth - 10)}`, ansi.statusBg, lineWidth));
    renderedCursorRow += 1;
  }

  const pendingAsap = Array.isArray(options.pendingAsap) ? options.pendingAsap : [];
  const pendingQueued = Array.isArray(options.pendingQueued) ? options.pendingQueued : [];
  for (const item of pendingAsap.slice(-4)) {
    renderedRows.push(panelLine(`  → ${compactLine(item.content || item, lineWidth - 6)}`, ansi.systemBg, lineWidth));
    renderedCursorRow += 1;
  }
  for (const item of pendingQueued.slice(-4)) {
    renderedRows.push(panelLine(`  ↳ ${compactLine(item.content || item, lineWidth - 6)}`, ansi.systemBg, lineWidth));
    renderedCursorRow += 1;
  }

  if (visible.topHidden > 0) {
    renderedRows.push(panelLine(`  ... ${visible.topHidden} earlier input row${visible.topHidden === 1 ? "" : "s"}`, ansi.systemBg, lineWidth));
    renderedCursorRow += 1;
  }

  if (useInputPadding) {
    renderedRows.push(panelLine("", ansi.userBg, lineWidth));
    renderedCursorRow += 1;
  }

  for (const row of rows.slice(visible.start, visible.end)) {
    const content = safeBuffer ? `${row.prefix}${row.text}` : `${row.prefix}${emptyHint}`;
    renderedRows.push(panelLine(content, ansi.userBg, lineWidth));
  }

  if (useInputPadding) {
    renderedRows.push(panelLine("", ansi.userBg, lineWidth));
  }

  if (visible.bottomHidden > 0) {
    renderedRows.push(panelLine(`  ... ${visible.bottomHidden} later input row${visible.bottomHidden === 1 ? "" : "s"}`, ansi.systemBg, lineWidth));
  }

  if (suggestions.length > 0) {
    renderedRows.push(panelLine(`${labelText("hint", { prompt: true })}${renderSuggestionList(suggestions, suggestionIndex)}`, ansi.systemBg, lineWidth));
  }
  if (options.commandCwd) {
    const footerStatus = options.footerStatus ? `  ${options.footerStatus}` : "";
    renderedRows.push(panelLine(`${labelText("cwd", { prompt: true })}${options.commandCwd}${footerStatus}`, ansi.systemBg, lineWidth));
  }

  return {
    rows,
    renderedRows,
    cursorRow: renderedCursorRow,
    absoluteCursorRow: cursorRow,
    cursorColumn: clamp(cursorColumn, 0, editorWidth(width) - 1),
  };
}

function cursorLocation(layout, cursor) {
  for (let index = 0; index < layout.rows.length; index += 1) {
    const row = layout.rows[index];
    const next = layout.rows[index + 1];
    if (cursor < row.end) {
      const localCursor = clamp(cursor - row.start, 0, row.text.length);
      return { rowIndex: index, column: stringCellWidth(row.text.slice(0, localCursor)) };
    }
    if (cursor === row.end) {
      if (next && next.start === cursor && (row.textCellWidth || stringCellWidth(row.text)) >= row.innerWidth) continue;
      return { rowIndex: index, column: row.textCellWidth || stringCellWidth(row.text) };
    }
  }
  const rowIndex = Math.max(layout.rows.length - 1, 0);
  const row = layout.rows[rowIndex];
  return { rowIndex, column: row.textCellWidth || stringCellWidth(row.text) };
}

function clearRenderedPrompt(previous) {
  if (!previous.lineCount) return;
  let sequence = ansi.cursorHide;
  const below = previous.lineCount - 1 - previous.cursorRow;
  if (below > 0) sequence += `\x1b[${below}B`;
  sequence += `\r${ansi.clearLine}`;
  for (let index = 1; index < previous.lineCount; index += 1) {
    sequence += `\x1b[1A\r${ansi.clearLine}`;
  }
  sequence += ansi.cursorShow;
  output.write(sequence);
}

function renderedRowsEqual(left = [], right = []) {
  if (left.length !== right.length) return false;
  return left.every((line, index) => line === right[index]);
}

export function buildPromptRenderSequence(layout, previous = { lineCount: 0, cursorRow: 0, renderedRows: [] }) {
  const previousRows = Array.isArray(previous.renderedRows) ? previous.renderedRows : [];
  const previousLineCount = Number(previous.lineCount) || 0;
  const previousCursorRow = Number(previous.cursorRow) || 0;
  const nextRows = layout.renderedRows || [];

  if (previousLineCount > 0 && renderedRowsEqual(previousRows, nextRows)) {
    const rowDelta = layout.cursorRow - previousCursorRow;
    return `${rowDelta > 0 ? `\x1b[${rowDelta}B` : rowDelta < 0 ? `\x1b[${Math.abs(rowDelta)}A` : ""}\r\x1b[${
      layout.cursorColumn + 1
    }G`;
  }

  let sequence = ansi.cursorHide;
  if (previousLineCount > 0) {
    const below = Math.max(previousLineCount - 1 - previousCursorRow, 0);
    if (below > 0) sequence += `\x1b[${below}B`;
    sequence += "\r";
    if (previousLineCount > 1) sequence += `\x1b[${previousLineCount - 1}A`;
  }

  const lineCount = Math.max(previousLineCount, nextRows.length);
  for (let index = 0; index < lineCount; index += 1) {
    sequence += `\r${ansi.clearLine}${nextRows[index] || ""}`;
    if (index < lineCount - 1) sequence += "\n";
  }

  const cursorUp = Math.max(lineCount - 1 - layout.cursorRow, 0);
  if (cursorUp > 0) sequence += `\x1b[${cursorUp}A`;
  sequence += `\r\x1b[${layout.cursorColumn + 1}G${ansi.cursorShow}`;
  return sequence;
}

function renderPromptBuffer(buffer, cursor, previous = { lineCount: 0, cursorRow: 0, renderedRows: [] }, options = {}) {
  const layout = buildPromptLayout(buffer, cursor, terminalWidth(), terminalHeight(), options);
  output.write(buildPromptRenderSequence(layout, previous));
  return {
    lineCount: layout.renderedRows.length,
    cursorRow: layout.cursorRow,
    renderedRows: layout.renderedRows,
  };
}

export function formatCommittedUserPromptLines(text = "", width = terminalWidth()) {
  const safeText = String(text || "");
  const lineWidth = editorWidth(width);
  const firstPrefix = labelText("user>", { prompt: true });
  const nextPrefix = labelText("...", { prompt: true });
  const rows = [];
  const sourceLines = safeText.split(/\r?\n/);

  for (const [lineIndex, sourceLine] of sourceLines.entries()) {
    const prefix = lineIndex === 0 ? firstPrefix : nextPrefix;
    const innerWidth = Math.max(lineWidth - prefix.length, 8);
    const wrapped = wrapTextLine(sourceLine, innerWidth);
    const chunks = wrapped.length > 0 ? wrapped : [""];
    for (const [chunkIndex, chunk] of chunks.entries()) {
      const rowPrefix = lineIndex === 0 && chunkIndex === 0 ? firstPrefix : nextPrefix;
      rows.push(panelLine(`${rowPrefix}${chunk}`, ansi.userBg, lineWidth));
    }
  }

  return rows.length > 0 ? rows : [panelLine(firstPrefix, ansi.userBg, lineWidth)];
}

function printCommittedUserInput(text = "") {
  for (const line of formatCommittedUserPromptLines(text)) outputLine(line);
}

function lineBounds(buffer, cursor) {
  const safeCursor = clamp(cursor, 0, buffer.length);
  const start = buffer.lastIndexOf("\n", safeCursor - 1) + 1;
  const nextNewline = buffer.indexOf("\n", safeCursor);
  const end = nextNewline === -1 ? buffer.length : nextNewline;
  return { start, end };
}

function insertAt(buffer, cursor, text) {
  return {
    buffer: `${buffer.slice(0, cursor)}${text}${buffer.slice(cursor)}`,
    cursor: cursor + text.length,
  };
}

function removeBefore(buffer, cursor) {
  if (cursor <= 0) return { buffer, cursor };
  const safeCursor = normalizeCursorBoundary(buffer, cursor);
  const start = previousGraphemeBoundary(buffer, safeCursor);
  return {
    buffer: `${buffer.slice(0, start)}${buffer.slice(safeCursor)}`,
    cursor: start,
  };
}

function removeAt(buffer, cursor) {
  if (cursor >= buffer.length) return { buffer, cursor };
  const safeCursor = normalizeCursorBoundary(buffer, cursor);
  const end = nextGraphemeBoundary(buffer, safeCursor);
  return {
    buffer: `${buffer.slice(0, safeCursor)}${buffer.slice(end)}`,
    cursor: safeCursor,
  };
}

function createAbortError(message = "Aborted with Ctrl+C", options = {}) {
  const error = new Error(message);
  error.code = "ABORT_ERR";
  error.name = "AbortError";
  error.source = options.source || "";
  error.exitSession = Boolean(options.exitSession);
  return error;
}

export function classifyEscapeAction({ active = false, pendingAsap = [] } = {}) {
  if (!active) return "noop";
  return "abort";
}

function scheduleRunForceExit(reason = "interrupt", forceExitMs = interruptForceExitMs()) {
  if (activeRunForceExitTimer || !Number.isFinite(forceExitMs) || forceExitMs <= 0) return;
  activeRunForceExitTimer = setTimeout(() => {
    restoreTerminalForExit();
    printSystemLine(`status=force_exit reason=${reason}`);
    process.exit(130);
  }, forceExitMs);
  activeRunForceExitTimer.unref?.();
}

function clearRunForceExit() {
  if (!activeRunForceExitTimer) return;
  clearTimeout(activeRunForceExitTimer);
  activeRunForceExitTimer = null;
}

function requestActiveRunStop({ source = "escape", exitSession = false, forceExitMs = interruptForceExitMs() } = {}) {
  if (!activeRunController) return false;
  activeRunExitAfterStop = activeRunExitAfterStop || Boolean(exitSession);
  activeRunAbortSource = activeRunAbortSource || source;
  const reason = source === "ctrl-c" ? "ctrl-c" : source === "sigterm" ? "sigterm" : "escape";
  const message =
    exitSession || source === "ctrl-c"
      ? "Interrupted by ctrl-c; stopping the session."
      : `Interrupted by ${reason}; stopping the active run.`;
  if (!activeRunController.signal.aborted) {
    printStatusEvent({ status: "stopping" }, "interrupt", `${reason}; hard stop in ${Math.ceil(forceExitMs / 1000)}s`);
    activeRunController.abort(createAbortError(message, { source, exitSession }));
  } else if (exitSession) {
    scheduleRunForceExit("second-interrupt", 100);
    return true;
  }
  scheduleRunForceExit(reason, forceExitMs);
  return true;
}

function clearActiveRunControl(controller) {
  if (activeRunController !== controller) return;
  activeRunController = null;
  activeRunAbortSource = "";
  activeRunExitAfterStop = false;
  clearRunForceExit();
}

function installProcessInterruptHandlers() {
  const onSigint = () => {
    if (requestActiveRunStop({ source: "ctrl-c", exitSession: true, forceExitMs: interruptForceExitMs() })) return;
    restoreTerminalForExit();
    printSystemLine("status=exit reason=ctrl-c");
    process.exit(130);
  };
  const onSigterm = () => {
    if (requestActiveRunStop({ source: "sigterm", exitSession: true, forceExitMs: 1000 })) return;
    restoreTerminalForExit();
    printSystemLine("status=exit reason=sigterm");
    process.exit(143);
  };
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  return () => {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
  };
}

export function activeRunSlashCommandAction(value = "") {
  const content = canonicalSlashPromptBuffer(value).trim();
  if (!content.startsWith("/")) return "";
  if (/^\/status(?:\s|$)/.test(content)) return "status";
  return "blocked";
}

function readTtyPrompt(options = {}) {
  return new Promise((resolve, reject) => {
    emitKeypressEvents(input);
    const wasRaw = Boolean(input.isRaw);
    let buffer = "";
    let cursor = 0;
    let rendered = { lineCount: 0, cursorRow: 0 };
    let preferredColumn = null;
    let redrawHandle = null;
    let suggestionAnchor = "";
    let suggestionIndex = 0;
    promptHistory.resetBrowsing();

    const clearPromptPanel = () => {
      if (!rendered.lineCount) return;
      clearRenderedPrompt(rendered);
      rendered = { lineCount: 0, cursorRow: 0, renderedRows: [] };
    };

    const cleanup = () => {
      if (redrawHandle) {
        clearImmediate(redrawHandle);
        redrawHandle = null;
      }
      input.off("keypress", handler);
      if (typeof input.setRawMode === "function") input.setRawMode(wasRaw);
      input.pause();
      output.write(ansi.cursorShow);
    };

    const renderNow = () => {
      if (redrawHandle) {
        clearImmediate(redrawHandle);
        redrawHandle = null;
      }
      const suggestions = commandSuggestions(suggestionAnchor || buffer.split("\n")[0] || "");
      rendered = renderPromptBuffer(buffer, cursor, rendered, {
        ...options,
        language: options.language || cliLanguage,
        suggestions,
        suggestionIndex,
      });
    };

    const redraw = () => {
      if (redrawHandle) return;
      redrawHandle = setImmediate(() => {
        redrawHandle = null;
        renderNow();
      });
    };

    const submit = () => {
      const canonical = canonicalSlashPromptBuffer(buffer);
      if (canonical !== buffer) {
        buffer = canonical;
        cursor = buffer.length;
      }
      if (shouldIgnorePromptSubmission(buffer)) {
        if (buffer.length > 0 || cursor !== 0) {
          buffer = "";
          cursor = 0;
          preferredColumn = null;
          suggestionAnchor = "";
          suggestionIndex = 0;
          promptHistory.resetBrowsing();
          redraw();
        }
        return;
      }
      clearPromptPanel();
      cleanup();
      printCommittedUserInput(buffer);
      promptHistory.recordSubmission(buffer);
      resolve(buffer);
    };

    const setBuffer = (nextBuffer, nextCursor = nextBuffer.length, { keepSuggestionAnchor = false, keepHistoryMode = false } = {}) => {
      buffer = nextBuffer;
      cursor = normalizeCursorBoundary(buffer, nextCursor);
      preferredColumn = null;
      if (!keepHistoryMode) promptHistory.resetBrowsing();
      if (!keepSuggestionAnchor) {
        suggestionAnchor = "";
        suggestionIndex = 0;
      }
      redraw();
    };

    const cycleSuggestion = (delta) => {
      const firstLine = buffer.split("\n")[0] || "";
      if (!suggestionAnchor) suggestionAnchor = firstLine;
      const suggestions = commandSuggestions(suggestionAnchor);
      if (suggestions.length === 0) {
        suggestionAnchor = "";
        suggestionIndex = 0;
        return false;
      }
      suggestionIndex = (suggestionIndex + delta + suggestions.length) % suggestions.length;
      setBuffer(suggestions[suggestionIndex], suggestions[suggestionIndex].length, { keepSuggestionAnchor: true });
      return true;
    };

    const suggestionModeActive = () => commandSuggestions(suggestionAnchor || buffer.split("\n")[0] || "").length > 1;

    const moveVertical = (direction) => {
      const historyNext = promptHistory.navigate(buffer, direction);
      if (historyNext) {
        setBuffer(historyNext.buffer, historyNext.cursor, { keepHistoryMode: true });
        return;
      }
      const layout = buildPromptLayout(buffer, cursor);
      const location = cursorLocation(layout, cursor);
      const targetRowIndex = location.rowIndex + direction;
      if (targetRowIndex < 0 || targetRowIndex >= layout.rows.length) return;
      const currentColumn = preferredColumn ?? location.column;
      const targetRow = layout.rows[targetRowIndex];
      cursor = cursorForRowCellColumn(buffer, targetRow, currentColumn);
      promptHistory.resetBrowsing();
      preferredColumn = currentColumn;
      redraw();
    };

    const handler = (str = "", key = {}) => {
      if (key.ctrl && key.name === "c") {
        clearPromptPanel();
        cleanup();
        reject(createAbortError("Interrupted by ctrl-c.", { source: "ctrl-c", exitSession: true }));
        return;
      }
      if ((key.ctrl && key.name === "j") || key.sequence === "\n") {
        promptHistory.resetBrowsing();
        ({ buffer, cursor } = insertAt(buffer, cursor, "\n"));
        preferredColumn = null;
        redraw();
        return;
      }
      if (key.name === "return" || key.name === "enter" || key.sequence === "\r" || str === "\r") {
        submit();
        return;
      }
      if (key.name === "backspace") {
        promptHistory.resetBrowsing();
        ({ buffer, cursor } = removeBefore(buffer, cursor));
        preferredColumn = null;
        suggestionAnchor = "";
        suggestionIndex = 0;
        redraw();
        return;
      }
      if (key.name === "delete") {
        promptHistory.resetBrowsing();
        ({ buffer, cursor } = removeAt(buffer, cursor));
        preferredColumn = null;
        suggestionAnchor = "";
        suggestionIndex = 0;
        redraw();
        return;
      }
      if (key.name === "left") {
        if (suggestionModeActive() && cycleSuggestion(-1)) return;
        promptHistory.resetBrowsing();
        cursor = previousGraphemeBoundary(buffer, cursor);
        preferredColumn = null;
        redraw();
        return;
      }
      if (key.name === "right") {
        if (suggestionModeActive() && cycleSuggestion(1)) return;
        promptHistory.resetBrowsing();
        cursor = nextGraphemeBoundary(buffer, cursor);
        preferredColumn = null;
        redraw();
        return;
      }
      if (key.name === "up") {
        if (suggestionModeActive() && cycleSuggestion(-1)) return;
        moveVertical(-1);
        return;
      }
      if (key.name === "down") {
        if (suggestionModeActive() && cycleSuggestion(1)) return;
        moveVertical(1);
        return;
      }
      if ((key.ctrl && key.name === "a") || key.name === "home") {
        promptHistory.resetBrowsing();
        cursor = lineBounds(buffer, cursor).start;
        preferredColumn = null;
        redraw();
        return;
      }
      if ((key.ctrl && key.name === "e") || key.name === "end") {
        promptHistory.resetBrowsing();
        cursor = lineBounds(buffer, cursor).end;
        preferredColumn = null;
        redraw();
        return;
      }
      if (key.ctrl && key.name === "u") {
        promptHistory.resetBrowsing();
        const bounds = lineBounds(buffer, cursor);
        buffer = `${buffer.slice(0, bounds.start)}${buffer.slice(cursor)}`;
        cursor = bounds.start;
        preferredColumn = null;
        redraw();
        return;
      }
      if (key.ctrl && key.name === "k") {
        promptHistory.resetBrowsing();
        const bounds = lineBounds(buffer, cursor);
        buffer = `${buffer.slice(0, cursor)}${buffer.slice(bounds.end)}`;
        preferredColumn = null;
        redraw();
        return;
      }
      if (key.name === "tab") {
        const suggestions = commandSuggestions(suggestionAnchor || buffer.split("\n")[0] || "");
        if (suggestions.length > 0) {
          promptHistory.resetBrowsing();
          buffer = suggestions[clamp(suggestionIndex, 0, suggestions.length - 1)];
          cursor = buffer.length;
          suggestionAnchor = "";
          suggestionIndex = 0;
        }
        preferredColumn = null;
        redraw();
        return;
      }
      if (key.name === "escape") {
        if (classifyEscapeAction({ active: false }) === "noop") return;
        return;
      }
      if (key.ctrl || key.meta) return;
      if (str && !key.sequence?.startsWith("\x1b")) {
        promptHistory.resetBrowsing();
        const text = str.replace(/\r/g, "");
        ({ buffer, cursor } = insertAt(buffer, cursor, text));
        preferredColumn = null;
        suggestionAnchor = "";
        suggestionIndex = 0;
        redraw();
      }
    };

    input.resume();
    input.setRawMode(true);
    input.on("keypress", handler);
    renderNow();
  });
}

async function readPromptAnswer(rl, state = {}, inputLines = null) {
  if (input.isTTY && output.isTTY && typeof input.setRawMode === "function") {
    return readTtyPrompt({
      commandCwd: state.commandCwd || process.cwd(),
      language: state.language || cliLanguage,
      footerStatus: modeFooterStatus(state),
    });
  }
  if (inputLines) {
    output.write(userPrompt());
    const next = await inputLines.next();
    if (!next.done) return next.value;
    const error = new Error("CLI input is closed.");
    error.code = "ERR_USE_AFTER_CLOSE";
    throw error;
  }
  return rl.question(userPrompt());
}

class LiveRunInput {
  constructor({ state, store, controller }) {
    this.state = state;
    this.store = store;
    this.controller = controller;
    this.buffer = "";
    this.cursor = 0;
    this.rendered = { lineCount: 0, cursorRow: 0, renderedRows: [] };
    this.redrawHandle = null;
    this.preferredColumn = null;
    this.pendingAsap = [];
    this.pendingQueued = [];
    this.statusLine = "";
    this.statusStartedAt = 0;
    this.statusTimer = null;
    this.wasRaw = Boolean(input.isRaw);
    this.started = false;
    this.handler = this.handleKey.bind(this);
  }

  get commandCwd() {
    return this.state.commandCwd || process.cwd();
  }

  start() {
    if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== "function") return false;
    emitKeypressEvents(input);
    input.resume();
    input.setRawMode(true);
    input.on("keypress", this.handler);
    activeRunInput = this;
    this.statusStartedAt = Date.now();
    this.statusTimer = setInterval(() => {
      if (this.started && this.statusLine) this.renderNow();
    }, 1000);
    this.statusTimer.unref?.();
    this.started = true;
    this.renderNow();
    return true;
  }

  async stop() {
    if (!this.started) return [];
    if (this.redrawHandle) {
      clearImmediate(this.redrawHandle);
      this.redrawHandle = null;
    }
    if (this.statusTimer) {
      clearInterval(this.statusTimer);
      this.statusTimer = null;
    }
    input.off("keypress", this.handler);
    if (typeof input.setRawMode === "function") input.setRawMode(this.wasRaw);
    this.clearForExternalOutput();
    output.write(ansi.cursorShow);
    if (activeRunInput === this) activeRunInput = null;
    this.started = false;

    const unappliedAsap = [...this.pendingAsap];
    if (unappliedAsap.length > 0) {
      await this.removeInboxItems(unappliedAsap.map((item) => item.id));
    }
    return [
      ...unappliedAsap.map((item) => ({ ...item, kind: "asap" })),
      ...this.pendingQueued.map((item) => ({ ...item, kind: "queued" })),
    ];
  }

  printLine(line = "") {
    this.clearForExternalOutput();
    output.write(`${line}\n`);
    this.renderNow();
  }

  clearForExternalOutput() {
    if (!this.rendered.lineCount) return;
    output.write(ansi.cursorHide);
    clearRenderedPrompt(this.rendered);
    this.rendered = { lineCount: 0, cursorRow: 0, renderedRows: [] };
    output.write(ansi.cursorShow);
  }

  currentStatusLine() {
    if (!this.statusLine) return "";
    const elapsed = formatElapsedDuration(Date.now() - (this.statusStartedAt || Date.now()));
    return compactLine(`${elapsed} · ${this.statusLine}`, Math.max(terminalWidth() - 16, 36));
  }

  renderNow() {
    if (this.redrawHandle) {
      clearImmediate(this.redrawHandle);
      this.redrawHandle = null;
    }
    this.rendered = renderPromptBuffer(this.buffer, this.cursor, this.rendered, {
      commandCwd: this.commandCwd,
      language: this.state.language || cliLanguage,
      footerStatus: modeFooterStatus(this.state),
      statusLine: this.currentStatusLine(),
      pendingAsap: this.pendingAsap,
      pendingQueued: this.pendingQueued,
    });
  }

  redraw() {
    if (this.redrawHandle) return;
    this.redrawHandle = setImmediate(() => {
      this.redrawHandle = null;
      this.renderNow();
    });
  }

  setBuffer(nextBuffer, nextCursor = nextBuffer.length) {
    this.buffer = String(nextBuffer || "");
    this.cursor = normalizeCursorBoundary(this.buffer, nextCursor);
    this.preferredColumn = null;
    this.redraw();
  }

  setStatus(value = "") {
    const nextStatus = compactLine(value, Math.max(terminalWidth() - 16, 36));
    if (this.statusLine === nextStatus) return;
    this.statusLine = nextStatus;
    this.redraw();
  }

  moveVertical(direction) {
    const layout = buildPromptLayout(this.buffer, this.cursor, terminalWidth(), terminalHeight(), {
      commandCwd: this.commandCwd,
      language: this.state.language || cliLanguage,
      footerStatus: modeFooterStatus(this.state),
      statusLine: this.currentStatusLine(),
      pendingAsap: this.pendingAsap,
      pendingQueued: this.pendingQueued,
    });
    const location = cursorLocation(layout, this.cursor);
    const targetRowIndex = location.rowIndex + direction;
    if (targetRowIndex < 0 || targetRowIndex >= layout.rows.length) return;
    const currentColumn = this.preferredColumn ?? location.column;
    const targetRow = layout.rows[targetRowIndex];
    this.cursor = cursorForRowCellColumn(this.buffer, targetRow, currentColumn);
    this.preferredColumn = currentColumn;
    this.redraw();
  }

  async removeInboxItems(ids = []) {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    await this.store
      .mutateInbox((items) => items.filter((item) => !idSet.has(item.id)))
      .catch(() => {});
  }

  async submitAsap() {
    const content = this.buffer.trim();
    if (!content) return;
    const slashAction = activeRunSlashCommandAction(content);
    if (slashAction === "status") {
      this.setBuffer("");
      printStatus(this.state);
      if (this.pendingAsap.length || this.pendingQueued.length) {
        printSystemLine(`pending asap=${this.pendingAsap.length} queued=${this.pendingQueued.length}`);
      }
      this.redraw();
      return;
    }
    if (slashAction === "blocked") {
      this.printLine(`${label("warn", ansi.red)} Slash commands are disabled while a run is active except /status. Press Esc/Ctrl+C to stop, or wait until idle.`);
      this.setStatus(`running · command ${compactLine(content, 24)} not accepted during active run`);
      return;
    }
    const item = {
      id: `cli-asap-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      content,
      priority: "asap",
      source: "cli-live",
    };
    this.pendingAsap.push(item);
    this.setBuffer("");
    await this.store.appendInbox(content, item).catch((error) => {
      this.pendingAsap = this.pendingAsap.filter((pending) => pending.id !== item.id);
      this.printLine(`${label("error", ansi.systemBg)} failed to pipe message: ${error.message}`);
    });
    await this.store.appendEvent("conversation.piped_input", {
      id: item.id,
      prompt: content,
      source: item.source,
      priority: item.priority,
    }).catch(() => {});
    this.redraw();
  }

  queueAfterFinish() {
    const content = this.buffer.trim();
    if (!content) return;
    const slashAction = activeRunSlashCommandAction(content);
    if (slashAction === "status") {
      this.setBuffer("");
      printStatus(this.state);
      this.redraw();
      return;
    }
    if (slashAction === "blocked") {
      this.printLine(`${label("warn", ansi.red)} Slash commands cannot be queued during a run. Wait until idle, then run ${content}.`);
      this.setStatus(`running · command ${compactLine(content, 24)} not queued`);
      return;
    }
    this.pendingQueued.push({
      id: `cli-queued-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      content,
      priority: "after-finish",
      source: "cli-live",
    });
    this.setBuffer("");
  }

  editLastQueued() {
    const item = this.pendingQueued.pop();
    if (!item) return;
    this.setBuffer(item.content);
  }

  editLastAsap() {
    const item = this.pendingAsap.pop();
    if (!item) return;
    void this.removeInboxItems([item.id]);
    this.setBuffer(item.content);
  }

  markApplied(data = {}) {
    const id = data.id || "";
    const prompt = String(data.prompt || "");
    if (id) {
      this.pendingAsap = this.pendingAsap.filter((item) => item.id !== id);
    } else if (prompt) {
      const index = this.pendingAsap.findIndex((item) => item.content === prompt);
      if (index >= 0) this.pendingAsap.splice(index, 1);
    }
    this.redraw();
  }

  handleKey(str = "", key = {}) {
    if (key.ctrl && key.name === "c") {
      this.setStatus("stopping · ctrl-c");
      requestActiveRunStop({ source: "ctrl-c", exitSession: true });
      return;
    }
    if (key.name === "escape") {
      const action = classifyEscapeAction({ active: true, pendingAsap: this.pendingAsap });
      this.setStatus("stopping · escape");
      if (action === "abort") requestActiveRunStop({ source: "escape", exitSession: false });
      return;
    }
    if (key.meta && key.name === "up") {
      this.editLastAsap();
      return;
    }
    if ((key.shift && key.name === "left") || key.sequence === "\x1b[1;2D") {
      this.editLastQueued();
      return;
    }
    if ((key.ctrl && key.name === "j") || key.sequence === "\n") {
      ({ buffer: this.buffer, cursor: this.cursor } = insertAt(this.buffer, this.cursor, "\n"));
      this.preferredColumn = null;
      this.redraw();
      return;
    }
    if (key.name === "return" || key.name === "enter" || key.sequence === "\r" || str === "\r") {
      void this.submitAsap();
      return;
    }
    if (key.name === "tab") {
      this.queueAfterFinish();
      return;
    }
    if (key.name === "backspace") {
      ({ buffer: this.buffer, cursor: this.cursor } = removeBefore(this.buffer, this.cursor));
      this.preferredColumn = null;
      this.redraw();
      return;
    }
    if (key.name === "delete") {
      ({ buffer: this.buffer, cursor: this.cursor } = removeAt(this.buffer, this.cursor));
      this.preferredColumn = null;
      this.redraw();
      return;
    }
    if (key.name === "left") {
      this.cursor = previousGraphemeBoundary(this.buffer, this.cursor);
      this.preferredColumn = null;
      this.redraw();
      return;
    }
    if (key.name === "right") {
      this.cursor = nextGraphemeBoundary(this.buffer, this.cursor);
      this.preferredColumn = null;
      this.redraw();
      return;
    }
    if (key.name === "up") {
      this.moveVertical(-1);
      return;
    }
    if (key.name === "down") {
      this.moveVertical(1);
      return;
    }
    if ((key.ctrl && key.name === "a") || key.name === "home") {
      this.cursor = lineBounds(this.buffer, this.cursor).start;
      this.preferredColumn = null;
      this.redraw();
      return;
    }
    if ((key.ctrl && key.name === "e") || key.name === "end") {
      this.cursor = lineBounds(this.buffer, this.cursor).end;
      this.preferredColumn = null;
      this.redraw();
      return;
    }
    if (key.ctrl && key.name === "u") {
      const bounds = lineBounds(this.buffer, this.cursor);
      this.buffer = `${this.buffer.slice(0, bounds.start)}${this.buffer.slice(this.cursor)}`;
      this.cursor = bounds.start;
      this.preferredColumn = null;
      this.redraw();
      return;
    }
    if (key.ctrl && key.name === "k") {
      const bounds = lineBounds(this.buffer, this.cursor);
      this.buffer = `${this.buffer.slice(0, this.cursor)}${this.buffer.slice(bounds.end)}`;
      this.preferredColumn = null;
      this.redraw();
      return;
    }
    if (key.ctrl || key.meta) return;
    if (str && !key.sequence?.startsWith("\x1b")) {
      const text = str.replace(/\r/g, "");
      ({ buffer: this.buffer, cursor: this.cursor } = insertAt(this.buffer, this.cursor, text));
      this.preferredColumn = null;
      this.redraw();
    }
  }
}

function aapsModeStatus(state = {}) {
  if (state.taskProfile !== "aaps") return "off";
  if (state.aapsMode === "auto") return "auto";
  return "on";
}

function veniceModeStatus(state = {}) {
  const providers = [state.provider, state.routeProvider, state.mainProvider].filter(Boolean);
  if (providers.includes("venice")) return "on";
  return state.veniceMode === "on" ? "on" : "off";
}

function modeFooterStatus(state = {}) {
  return [
    `scs=${normalizeScsMode(state.enableScs || "off")}`,
    `aaps=${aapsModeStatus(state)}`,
    `venice=${veniceModeStatus(state)}`,
  ].join(" ");
}

function printStatus(state) {
  printSystemLine(`project=${process.cwd()}`);
  printSystemLine(`cwd=${state.commandCwd || process.cwd()} ${modeFooterStatus(state)}`);
  printSystemLine(`session=${state.sessionId || "new"}`);
  if (state.runtimeRevision) printSystemLine(`runtimeRevision=${state.runtimeRevision} source=saved`);
  const progress =
    state.currentStep && state.currentMaxSteps ? ` progress=${state.currentStep}/${state.currentMaxSteps}` : state.currentStep ? ` progress=${state.currentStep}` : "";
  printSystemLine(`status=${state.status || "idle"}${progress}${state.activeGoal ? ` workingOn=${state.activeGoal}` : ""}`);
  printSystemLine(`language=${state.language || cliLanguage} (${languageLabel(state.language || cliLanguage)})`);
  if (state.lastEvent) printSystemLine(`last=${state.lastEvent}`);
  printSystemLine(`provider=${state.provider || "auto"} routing=${state.routingMode} model=${state.model || "auto"}`);
  printSystemLine(
    `roles route=${state.routeProvider || "localllm"}/${state.routeModel || "localllm-fast"} main=${
      state.mainProvider || "localllm"
    }/${state.mainModel || "localllm-deep"} spare=${state.spareProvider || "localllm"}/${state.spareModel || "localllm-deep"}`
  );
  printSystemLine(`profile=${state.taskProfile} maxSteps=${state.maxSteps}`);
  printSystemLine(
    `permission=${state.permissionMode || "normal"} shell=${state.allowShellTool} files=${state.allowFileTools} writePolicy=${state.workspaceWritePolicy || "allow"} webSearch=${state.allowWebSearch} mcp=${state.allowMcpTools} scouts=${state.allowParallelScouts}:${state.parallelScoutCount} scs=${state.enableScs || "off"} auxiliary=${state.allowAuxiliaryTools} sandbox=${state.sandboxMode} installs=${state.packageInstallPolicy}`
  );
  if (state.sandboxMode !== "host") {
    printSystemLine(`dockerWorkspace=/workspace -> ${state.commandCwd || process.cwd()}`);
  }
}

function setPermissionMode(state, mode = "normal", { announce = true } = {}) {
  const normalized = normalizePermissionMode(mode, state.permissionMode || "normal");
  applyPermissionMode(state, normalized, { override: true });
  state.sandboxMode = normalizeSandboxMode(state.sandboxMode);
  state.packageInstallPolicy = normalizePackageInstallPolicy(state.packageInstallPolicy);
  if (announce) {
    printSystemLine(
      `permission=${state.permissionMode} sandbox=${state.sandboxMode} installs=${state.packageInstallPolicy} writePolicy=${state.workspaceWritePolicy} destructive=${state.allowDestructive} passwords=${state.allowPasswords}`
    );
    printAgentMessage(`${permissionModeLabel(state.permissionMode)} mode: ${permissionModeDescription(state.permissionMode)}`);
  }
  return state.permissionMode;
}

function snapshotPermissionState(state) {
  return {
    permissionMode: state.permissionMode,
    sandboxMode: state.sandboxMode,
    packageInstallPolicy: state.packageInstallPolicy,
    workspaceWritePolicy: state.workspaceWritePolicy,
    allowShellTool: state.allowShellTool,
    allowFileTools: state.allowFileTools,
    allowDestructive: state.allowDestructive,
    allowPasswords: state.allowPasswords,
    allowOutsideWorkspaceFileTools: state.allowOutsideWorkspaceFileTools,
  };
}

function restorePermissionState(state, snapshot = {}) {
  for (const [key, value] of Object.entries(snapshot)) state[key] = value;
}

async function askPermissionApproval(advice = {}) {
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== "function") return null;
  const category = advice.category || "permission";
  const targetMode = permissionModeForApprovalCategory(category);
  return selectModelChoice({
    title: "Permission approval required",
    subtitle: compactLine(advice.summary || advice.reason || "Choose whether to continue with a stronger permission mode.", 104),
    options: [
      {
        action: "group",
        value: "no",
        label: "No",
        description: "Keep current permissions and stop this blocked operation.",
      },
      {
        action: "group",
        value: "once",
        label: "Yes this time",
        description: `Temporarily continue this task in ${permissionModeLabel(targetMode).toLowerCase()} mode.`,
      },
      {
        action: "group",
        value: "always",
        label: "Yes and always",
        description: `Switch this session to ${permissionModeLabel(targetMode).toLowerCase()} mode.`,
      },
    ],
    escapeValue: { value: "no" },
  });
}

async function maybeContinueAfterPermissionApproval(advice, state, packageDir, { approvalDepth = 0, originalGoal = "" } = {}) {
  if (!advice || approvalDepth > 0) return [];
  const selected = await askPermissionApproval(advice);
  if (!selected || selected.value === "no") {
    printSystemLine("permission=declined");
    return [];
  }

  const targetMode = permissionModeForApprovalCategory(advice.category || "");
  const previous = snapshotPermissionState(state);
  setPermissionMode(state, targetMode, { announce: true });
  const approvalPrompt = [
    "Continue the same task after the user approved the previously blocked permission.",
    originalGoal ? `Original request: ${originalGoal}` : "",
    "Do not repeat unrelated blocked actions.",
    "Keep the work scoped to the user's request and verify outputs before finishing.",
  ]
    .filter(Boolean)
    .join(" ");

  try {
    return await runPrompt(approvalPrompt, state, packageDir, { approvalDepth: approvalDepth + 1 });
  } finally {
    if (selected.value === "once") {
      restorePermissionState(state, previous);
      printSystemLine(
        `permission=${state.permissionMode} sandbox=${state.sandboxMode} installs=${state.packageInstallPolicy} writePolicy=${state.workspaceWritePolicy}`
      );
    }
  }
}

function isAbortError(error) {
  return error?.code === "ABORT_ERR" || error?.name === "AbortError";
}

function formatSessionLine(session) {
  const title = session.title || session.goal || "";
  const preview = title ? ` ${title.slice(0, 72)}` : "";
  return `${session.sessionId} ${session.provider || "unknown"}/${session.model || "unknown"} ${session.updatedAt || ""}${preview}`.trim();
}

function autoSessionTitle(state) {
  const route = `${state.routeProvider || state.provider || "auto"}/${state.routeModel || state.model || "auto"}`;
  const main = `${state.mainProvider || state.provider || "auto"}/${state.mainModel || state.model || "auto"}`;
  const goal = String(state.activeGoal || "").replace(/\s+/g, " ").trim();
  const prefix = state.taskProfile && state.taskProfile !== "auto" ? state.taskProfile : "auto";
  return [prefix, `route ${route}`, `main ${main}`, goal.slice(0, 36)].filter(Boolean).join(" · ").slice(0, 90);
}

async function latestSession() {
  const sessions = await listProjectSessions(process.cwd(), 1);
  return sessions[0] || null;
}

function runtimeValuesEqual(left, right) {
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && JSON.stringify(left) === JSON.stringify(right);
  }
  return left === right;
}

function interactiveRuntimePatch(state) {
  if (!state.runtimeSnapshot) return undefined;
  const patch = {};
  for (const field of SESSION_RUNTIME_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(state, field)) continue;
    if (!runtimeValuesEqual(state[field], state.runtimeSnapshot[field])) patch[field] = state[field];
  }
  return Object.keys(patch).length > 0 ? patch : undefined;
}

function interactiveRuntimeArgs(state) {
  return Object.fromEntries(
    SESSION_RUNTIME_FIELDS
      .filter((field) => Object.prototype.hasOwnProperty.call(state, field))
      .map((field) => [field, state[field]])
  );
}

async function hydrateInteractiveSessionRuntime(
  state,
  sessionId,
  { runtimePatch, expectedRuntimeRevision } = {}
) {
  const paths = projectPaths(process.cwd());
  const store = new SessionStore(paths.globalSessionsDir, sessionId, sessionStoreOptions(process.cwd(), sessionId));
  const savedState = await store.loadState();
  if (!savedState) throw new Error(`No saved session found for "${sessionId}".`);

  const current = resolveSessionRuntime({ state: savedState });
  const hasPatch = runtimePatch && Object.keys(runtimePatch).length > 0;
  const resolved = resolveSessionRuntime({
    state: savedState,
    runtimePatch: hasPatch ? runtimePatch : undefined,
    expectedRevision: expectedRuntimeRevision ?? current.snapshot.revision,
  });
  Object.assign(state, resolved.runtimeOverrides);
  state.sessionId = sessionId;
  state.runtimeSnapshot = current.snapshot;
  state.runtimeRevision = current.snapshot.revision;
  state.aapsMode = state.taskProfile === "aaps" ? "on" : "off";
  state.veniceMode = [state.provider, state.routeProvider, state.mainProvider].includes("venice") ? "on" : "off";
  setCliLanguage(state.language);
  return resolved;
}

function printHistoryEntry(entry) {
  if (entry.role === "tool") {
    const time = entry.at ? new Date(entry.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
    try {
      const parsed = JSON.parse(entry.content || "{}");
      if (parsed.toolName === "finish" && printEmbeddedWorkspaceResult(parsed.result || parsed.args?.result || "", { labelName: "finish", time })) {
        return;
      }
      if (parsed.diff) {
        printWorkspaceChange(parsed);
        return;
      }
      outputLine(`${label(parsed.ok === false ? "fail" : "done", parsed.ok === false ? ansi.red : ansi.systemBg)} ${toolStatusDetails(parsed)}`);
      return;
    } catch {
      printHistoryBlock("tool", entry.content, { time, bg: ansi.systemBg });
      return;
    }
  }
  const role = entry.role === "assistant" ? "aginti>" : entry.role === "user" ? "user>" : String(entry.role || "note");
  const bg = role === "aginti>" ? ansi.agentBg : role === "user>" ? ansi.userBg : ansi.systemBg;
  const time = entry.at ? new Date(entry.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  if (
    entry.role === "assistant" &&
    printEmbeddedWorkspaceResult(entry.content, {
      labelName: role,
      time,
      bg,
      includeDiffs: !entry.suppressEmbeddedWorkspaceDiffs,
    })
  ) {
    return;
  }
  printHistoryBlock(role, entry.content, { time, bg });
}

function timestampMs(value = "") {
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

function isReplayableResumeEvent(event = {}) {
  const type = String(event.type || "");
  const data = event.data || {};
  if (type === "plan.created") return Boolean(data.plan);
  if (
    [
      "budget.initialized",
      "conversation.continued",
      "conversation.queued_input_applied",
      "file.changed",
      "session.failed",
      "session.finished",
      "session.stopped",
      "tool.blocked",
      "tool.failed",
      "tool.skipped",
      "tool.started",
    ].includes(type)
  ) {
    return true;
  }
  if (type === "tool.completed") {
    const toolName = String(data.toolName || "");
    return ["run_command", "write_file", "apply_patch", "create_artifact"].includes(toolName) || data.ok === false || data.blocked || data.error;
  }
  return false;
}

function resumeTimelineItems(chat = [], events = [], { limit = 0 } = {}) {
  const shownChat = limit > 0 ? chat.slice(-limit) : chat;
  const firstChatTime = limit > 0 && shownChat.length > 0 ? timestampMs(shownChat[0].at) : 0;
  const eventList = Array.isArray(events) ? events : [];
  const workspaceChangeKeys = new Set(eventList.map(eventWorkspaceChangeFingerprint).filter(Boolean));
  const workspaceChangePaths = new Set(eventList.map(eventWorkspaceChangePath).filter(Boolean));
  const chatResultFingerprints = new Set(
    (Array.isArray(chat) ? chat : [])
      .filter((entry) => entry?.role === "assistant" && entry?.content)
      .map((entry) => timelineTextFingerprint(entry.content))
      .filter(Boolean)
  );
  const finishResultFingerprints = new Set(
    eventList
      .filter((event) => (event.type === "tool.completed" && event.data?.toolName === "finish") || event.type === "session.finished")
      .map((event) => timelineTextFingerprint(event.data?.result || ""))
      .filter(Boolean)
  );
  const terminalToolKeys = new Set(
    eventList
      .filter((event) => ["tool.completed", "tool.failed", "tool.skipped", "tool.blocked"].includes(event.type))
      .map(toolLifecycleKey)
      .filter(Boolean)
  );
  const shouldSuppressEvent = (event = {}) => {
    const type = String(event.type || "");
    const data = event.data || {};
    const toolName = String(data.toolName || "");
    const resultFingerprint = timelineTextFingerprint(data.result || data.args?.result || "");
    if (type === "tool.started" && terminalToolKeys.has(toolLifecycleKey(event))) return true;
    if (type === "tool.started" && toolName === "finish" && resultFingerprint) {
      return chatResultFingerprints.has(resultFingerprint) || finishResultFingerprints.has(resultFingerprint);
    }
    if (["tool.completed", "tool.failed", "tool.skipped"].includes(type)) {
      if (toolName === "finish" && resultFingerprint && chatResultFingerprints.has(resultFingerprint)) return true;
      if (["write_file", "apply_patch"].includes(toolName)) {
        const pathKey = String(data.path || data.args?.path || data.args?.file || "").replace(/\\/g, "/").trim();
        if (pathKey && workspaceChangePaths.has(pathKey)) return true;
        const changeKey = eventWorkspaceChangeFingerprint(event);
        if (changeKey && workspaceChangeKeys.has(changeKey)) return true;
      }
    }
    if (type === "session.finished" && resultFingerprint) {
      return chatResultFingerprints.has(resultFingerprint) || finishResultFingerprints.has(resultFingerprint);
    }
    return false;
  };
  const chatItems = shownChat.map((entry, index) => {
    const embeddedChanges = entry.role === "assistant" ? embeddedWorkspaceChangesFromText(entry.content) : [];
    const suppressEmbeddedWorkspaceDiffs =
      embeddedChanges.length > 0 && embeddedChanges.every((change) => workspaceChangeKeys.has(workspaceChangeFingerprint(change)));
    return {
      kind: "chat",
      entry: { ...entry, suppressEmbeddedWorkspaceDiffs },
      order: index * 2,
      at: timestampMs(entry.at),
    };
  });
  const eventItems = eventList
    .map((event, index) => ({ event, index }))
    .filter(({ event }) => isReplayableResumeEvent(event))
    .filter(({ event }) => !firstChatTime || timestampMs(event.timestamp) >= firstChatTime)
    .filter(({ event }) => !shouldSuppressEvent(event))
    .map(({ event, index }) => ({
      kind: "event",
      event,
      order: index * 2 + 1,
      at: timestampMs(event.timestamp),
    }));
  return [...chatItems, ...eventItems].sort((left, right) => (left.at || 0) - (right.at || 0) || left.order - right.order);
}

function printResumeEvent(event = {}) {
  const type = String(event.type || "");
  const data = event.data || {};
  if (type === "plan.created") {
    printWrapped(`${label("plan", ansi.systemBg)} `, data.plan || "");
    return true;
  }
  if (type === "tool.started") {
    outputLine(`${label("tool", ansi.statusBg)} ${toolStatusDetails(data)}`);
    return true;
  }
  if (type === "tool.completed" || type === "tool.failed" || type === "tool.skipped") {
    const failed = type === "tool.failed" || data.ok === false || data.blocked || data.error;
    if (data.diff) {
      printWorkspaceChange(data);
      return true;
    }
    if (data.toolName === "finish" && printEmbeddedWorkspaceResult(data.result || data.args?.result || "", { labelName: "finish" })) {
      return true;
    }
    if (data.toolName === "run_command") {
      printCommandOutputLog({
        command: data.args?.command || data.command || "",
        stdout: data.stdout || "",
        stderr: data.stderr || "",
        diagnosticHint: data.diagnosticHint || "",
        commandPolicy: data.commandPolicy,
        blocked: Boolean(data.blocked),
        error: data.error || data.reason || "",
        permissionAdvice: data.permissionAdvice || null,
      });
    }
    outputLine(`${label(failed ? "fail" : "done", failed ? ansi.red : ansi.systemBg)} ${toolStatusDetails(data)}`);
    return true;
  }
  if (type === "tool.blocked") {
    outputLine(`${label("perm", ansi.red)} ${compactLine(data.reason || data.permissionAdvice?.summary || data.toolName || "Permission blocked.", 104)}`);
    if (data.permissionAdvice?.suggestedCommand) outputLine(`${color(" | ", ansi.red)} rerun: ${compactLine(data.permissionAdvice.suggestedCommand, 120)}`);
    if (data.permissionAdvice?.trustedHostCommand) outputLine(`${color(" | ", ansi.red)} host: ${compactLine(data.permissionAdvice.trustedHostCommand, 120)}`);
    return true;
  }
  if (type === "file.changed") {
    if (data.diff) printWorkspaceChange(data);
    else outputLine(`${label("write", ansi.systemBg)} ${compactLine(formatWorkspaceChange(data).summary, 92)}`);
    return true;
  }
  if (type === "budget.initialized") {
    outputLine(`${label("state", ansi.systemBg)} budget=${data.currentMaxSteps || data.initialMaxSteps || data.maxSteps || "unknown"} steps`);
    return true;
  }
  if (type === "conversation.continued") {
    outputLine(`${label("state", ansi.systemBg)} continued=${compactLine(data.prompt || "", 76)}`);
    return true;
  }
  if (type === "conversation.queued_input_applied") {
    outputLine(`${label("state", ansi.systemBg)} queued_input_applied=${data.priority === "asap" ? "asap" : "normal"}`);
    return true;
  }
  if (type === "session.finished") {
    if (printEmbeddedWorkspaceResult(data.result || "", { labelName: "finish" })) return true;
    outputLine(`${label("state", ansi.systemBg)} status=finished${data.result ? ` result=${compactLine(data.result, 86)}` : ""}`);
    return true;
  }
  if (type === "session.failed") {
    outputLine(`${label("state", ansi.red)} status=failed${data.error ? ` error=${compactLine(data.error, 86)}` : ""}`);
    return true;
  }
  if (type === "session.stopped") {
    outputLine(`${label("state", ansi.systemBg)} status=stopped${data.reason ? ` reason=${compactLine(data.reason, 86)}` : ""}`);
    return true;
  }
  return false;
}

async function printResumeHistory(state, { limit = 0 } = {}) {
  if (!state.sessionId) return;
  const paths = projectPaths(process.cwd());
  const store = new SessionStore(paths.globalSessionsDir, state.sessionId, sessionStoreOptions(process.cwd(), state.sessionId));
  const saved = await store.loadState().catch(() => null);
  const events = await store.loadEvents().catch(() => []);
  const chat = Array.isArray(saved?.chat) ? saved.chat.filter((entry) => entry?.content) : [];
  promptHistory.seedFromChat(chat, state.sessionId);
  const timeline = resumeTimelineItems(chat, events, { limit });
  const replayedEvents = timeline.filter((item) => item.kind === "event").length;
  const metadata = `chat=${chat.length}${events.length > 0 ? ` events=${events.length}` : ""}${replayedEvents > 0 ? ` replay=${replayedEvents}` : ""}`;
  if (timeline.length === 0) {
    printSystemLine(`resume history session=${state.sessionId} ${metadata}`);
    return;
  }

  printSystemLine(
    `resume history session=${state.sessionId} ${metadata}${limit > 0 ? ` showing=${timeline.length}/${chat.length + events.length}` : ""}`
  );
  if (events.length > replayedEvents) {
    printSystemLine("resume note=showing chat plus key run events; full raw events remain in events.jsonl and artifacts/.");
  }
  for (const item of timeline) {
    if (item.kind === "chat") printHistoryEntry(item.entry);
    else printResumeEvent(item.event);
  }
}

function toolStatusDetails(data = {}) {
  const tool = data.toolName || "unknown";
  const args = data.args || {};
  if (tool === "run_command" && args.command) return `${tool}: ${compactLine(args.command, 58)}`;
  if ((tool === "write_file" || tool === "apply_patch" || tool === "read_file" || tool === "open_workspace_file") && args.path) {
    return `${tool}: ${compactLine(args.path, 58)}`;
  }
  if ((tool === "send_to_canvas" || tool === "create_artifact") && (args.title || args.kind)) {
    return `${tool}: ${compactLine([args.title || "canvas artifact", args.kind || "", args.selected ? "selected" : ""].filter(Boolean).join(" · "), 72)}`;
  }
  if (["open_url", "web_search", "read_web_page", "web_research", "deep_research"].includes(tool) && (args.url || args.query || args.q)) {
    return `${tool}: ${compactLine(args.url || args.query || args.q, 58)}`;
  }
  return tool;
}

function printStatusEvent(state, label, details = "", meta = {}) {
  const safeDetails = compactLine(details, 72);
  if (meta.step) state.currentStep = meta.step;
  if (meta.maxSteps) state.currentMaxSteps = meta.maxSteps;
  const progress =
    state.currentStep && state.currentMaxSteps ? `step ${state.currentStep}/${state.currentMaxSteps} · ` : state.currentStep ? `step ${state.currentStep} · ` : "";
  state.lastEvent = `${progress}${safeDetails ? `${label}: ${safeDetails}` : label}`;
  const statusText = `${state.status || "running"} · ${state.lastEvent}`;
  if (activeRunInput) {
    activeRunInput.setStatus(statusText);
    return;
  }
  printSystemLine(`status=${statusText}`);
}

function attachRunInterrupts(controller) {
  if (!input.isTTY || typeof input.setRawMode !== "function") return () => {};

  emitKeypressEvents(input);
  const wasRaw = Boolean(input.isRaw);
  input.resume();
  input.setRawMode(true);
  const handler = (_str, key = {}) => {
    const isEscape = key.name === "escape";
    const isCtrlC = key.ctrl && key.name === "c";
    if (!isEscape && !isCtrlC) return;
    if (controller.signal.aborted) return;
    const reason = isEscape ? "escape" : "ctrl-c";
    printSystemLine(`status=stopping reason=${reason}`);
    requestActiveRunStop({ source: reason, exitSession: isCtrlC });
  };
  input.on("keypress", handler);
  return () => {
    input.off("keypress", handler);
    if (typeof input.setRawMode === "function") {
      input.setRawMode(wasRaw);
    }
  };
}

async function printResumeHint(state) {
  const sessionId = state.sessionId || "";
  console.log("");
  if (sessionId) {
    printAgentMessage(["Interrupted. Session saved.", `Resume: aginti resume ${sessionId}`, `One-shot: aginti resume ${sessionId} "continue"`].join("\n"));
  } else {
    printAgentMessage("Interrupted. No active session yet.");
    const sessions = await listProjectSessions(process.cwd(), 5).catch(() => []);
    if (sessions.length > 0) {
      printAgentMessage(
        [
          "Recent sessions:",
          ...sessions.map((session) => `  ${formatSessionLine(session)}`),
          `Resume latest: aginti resume ${sessions[0].sessionId}`,
          "List all: aginti sessions list",
        ].join("\n")
      );
    } else {
      printAgentMessage("Restart: aginti");
    }
  }
}

function createState(args = {}) {
  const permissionMode = normalizePermissionMode(args.permissionMode || process.env.AGINTI_PERMISSION_MODE || "normal");
  const permissionDefaults = applyPermissionMode({}, permissionMode, { override: true });
  return {
    provider: args.provider || "",
    model: args.model || "",
    routingMode: args.routingMode || "smart",
    commandCwd: args.commandCwd || process.cwd(),
    permissionMode,
    sandboxMode: normalizeSandboxMode(args.sandboxMode || permissionDefaults.sandboxMode || "docker-workspace"),
    packageInstallPolicy: normalizePackageInstallPolicy(args.packageInstallPolicy || permissionDefaults.packageInstallPolicy || "allow"),
    workspaceWritePolicy: args.workspaceWritePolicy || permissionDefaults.workspaceWritePolicy || "allow",
    allowShellTool: args.allowShellTool ?? permissionDefaults.allowShellTool ?? true,
    allowFileTools: args.allowFileTools ?? permissionDefaults.allowFileTools ?? true,
    allowAuxiliaryTools: args.allowAuxiliaryTools ?? false,
    allowHostedImagePerception: args.allowHostedImagePerception ?? false,
    allowHostedWebResearch: args.allowHostedWebResearch ?? false,
    allowHostedJsonSpecialist: args.allowHostedJsonSpecialist ?? false,
    allowHostedWritingSpecialist: args.allowHostedWritingSpecialist ?? false,
    allowWebSearch: args.allowWebSearch ?? true,
    allowMcpTools: args.allowMcpTools ?? true,
    allowParallelScouts: args.allowParallelScouts ?? false,
    enableScs: normalizeScsMode(args.enableScs || process.env.AGINTI_SCS_MODE || DEFAULT_SCS_MODE),
    parallelScoutCount: args.parallelScoutCount || 3,
    allowWrapperTools: args.allowWrapperTools ?? false,
    allowDestructive: args.allowDestructive ?? permissionDefaults.allowDestructive ?? false,
    allowPasswords: args.allowPasswords ?? permissionDefaults.allowPasswords ?? false,
    allowOutsideWorkspaceFileTools:
      args.allowOutsideWorkspaceFileTools ?? permissionDefaults.allowOutsideWorkspaceFileTools ?? false,
    preferredWrapper: args.preferredWrapper || "codex",
    routeProvider: args.routeProvider || "",
    routeModel: args.routeModel || "",
    routeReasoning: isReasoningLevel(args.routeReasoning) ? reasoningConfigValue(args.routeReasoning) : "",
    mainProvider: args.mainProvider || "",
    mainModel: args.mainModel || "",
    mainReasoning: isReasoningLevel(args.mainReasoning) ? reasoningConfigValue(args.mainReasoning) : "",
    spareProvider: args.spareProvider || "localllm",
    spareModel: args.spareModel || "localllm-deep",
    spareReasoning: isReasoningLevel(args.spareReasoning) ? reasoningConfigValue(args.spareReasoning) : args.spareReasoning || "medium",
    wrapperModel: args.wrapperModel || CODEX_CLI_DEFAULT_MODEL,
    wrapperReasoning: args.wrapperReasoning || "medium",
    auxiliaryProvider: args.auxiliaryProvider || "grsai",
    auxiliaryModel: args.auxiliaryModel || defaultAuxiliaryModel(args.auxiliaryProvider),
    taskProfile: normalizeTaskProfile(args.taskProfile || "auto"),
    aapsMode: normalizeTaskProfile(args.taskProfile || "auto") === "aaps" ? "on" : "off",
    veniceMode: "",
    language: resolveLanguage(args.language || process.env.AGINTI_LANGUAGE || ""),
    headless: args.headless ?? false,
    maxSteps:
      Number.isFinite(args.maxSteps) && args.maxSteps > 0
        ? args.maxSteps
        : defaultMaxStepsForProfile(args.taskProfile || (args.latex ? "latex" : "auto")),
    dynamicSteps: args.dynamicSteps || process.env.AGINTI_DYNAMIC_STEPS || "auto",
    dynamicStepExtensionLimit: args.dynamicStepExtensionLimit,
    dynamicStepHardCap: args.dynamicStepHardCap,
    dynamicStepExtensionSize: args.dynamicStepExtensionSize,
    sessionId: args.resume || "",
    runtimeSnapshot: null,
    runtimeRevision: 0,
    initialRuntimePatch: args.runtimePatch,
    initialExpectedRuntimeRevision: args.expectedRuntimeRevision,
    webAppUrl: args.webAppUrl || "",
    webAppNotice: args.webAppNotice || "",
  };
}

function parseProviderModel(value, fallbackProvider = "") {
  const text = String(value || "").trim();
  if (!text) return { provider: fallbackProvider, model: "" };
  if (text.includes("/")) {
    const [provider, ...modelParts] = text.split("/");
    return {
      provider: provider.trim() || fallbackProvider,
      model: modelParts.join("/").trim(),
    };
  }
  const parts = text.split(/\s+/).filter(Boolean);
  if (parts.length >= 2 && ["deepseek", "openai", "openrouter", "qwen", "venice", "mock", "grsai", "venice-image"].includes(parts[0])) {
    return { provider: parts[0], model: parts.slice(1).join(" ") };
  }
  return { provider: fallbackProvider, model: text };
}

function useDeepSeekDefaults(state) {
  const roles = getModelRoleDefaults();
  state.routingMode = "smart";
  state.provider = roles.route.provider || "localllm";
  state.model = "";
  state.veniceMode = "off";
  state.routeProvider = roles.route.provider || "localllm";
  state.routeModel = roles.route.model || "localllm-fast";
  state.routeReasoning = roles.route.reasoning || "";
  state.mainProvider = roles.main.provider || "localllm";
  state.mainModel = roles.main.model || "localllm-deep";
  state.mainReasoning = roles.main.reasoning || "";
}

function veniceTextModelChoices() {
  return [
    {
      provider: "venice",
      model: "venice-uncensored-1-2",
      label: "Venice 1.2",
      description: "default Venice text model; 128K context",
    },
    {
      provider: "venice",
      model: "venice-uncensored",
      label: "Venice 1.1",
      description: "legacy Venice text model; 32K context",
    },
    {
      provider: "venice",
      model: "gemma-4-uncensored",
      label: "Gemma 4",
      description: "Gemma-family Venice text model; 256K context",
    },
    {
      action: "disable",
      provider: "localllm",
      model: "localllm-fast",
      label: "Disable Venice",
      description: "restore configured route/main defaults",
    },
  ];
}

function resolveVeniceTextModel(value = "") {
  const normalized = String(value).trim().toLowerCase();
  if (!normalized || normalized === "on" || normalized === "venice" || normalized === "1.2" || normalized === "venice-1.2") {
    return "venice-uncensored-1-2";
  }
  if (
    normalized === "1.1" ||
    normalized === "venice-1.1"
  ) {
    return "venice-uncensored";
  }
  if (normalized === "legacy" || normalized === "venice-uncensored") {
    return "venice-uncensored";
  }
  if (normalized === "e2ee" || normalized === "e2ee-venice-uncensored-24b-p") {
    return "e2ee-venice-uncensored-24b-p";
  }
  if (normalized === "gemma" || normalized === "gemma4" || normalized === "gemma-4" || normalized === "gemma-4-uncensored") {
    return "gemma-4-uncensored";
  }
  const exact = veniceTextModelChoices().find((item) => item.model.toLowerCase() === normalized);
  return exact?.model || "";
}

function useVeniceModels(state, routeModel = "venice-uncensored-1-2", mainModel = routeModel) {
  state.routingMode = "smart";
  state.provider = "venice";
  state.model = "";
  state.veniceMode = "on";
  state.routeProvider = "venice";
  state.routeModel = routeModel;
  state.mainProvider = "venice";
  state.mainModel = mainModel;
}

function printModelRoles(state) {
  const roles = getModelRoleDefaults({
    routeProvider: state.routeProvider,
    routeModel: state.routeModel,
    routeReasoning: state.routeReasoning,
    mainProvider: state.mainProvider,
    mainModel: state.mainModel,
    mainReasoning: state.mainReasoning,
    spareProvider: state.spareProvider,
    spareModel: state.spareModel,
    spareReasoning: state.spareReasoning,
    wrapperModel: state.wrapperModel,
    wrapperReasoning: state.wrapperReasoning,
    auxiliaryProvider: state.auxiliaryProvider,
    auxiliaryModel: state.auxiliaryModel,
  });
  const roleLines = Object.values(roles).map((role) => {
    const reasoning = role.reasoning !== undefined ? formatReasoningSuffix(role.reasoning) : "";
    return `${role.command.padEnd(12)} ${role.provider}/${role.model}${reasoning}\n  ${role.description}`;
  });
  const groups = Object.entries(MODEL_PROVIDER_GROUPS).map(([id, group]) => {
    const models = modelsForProviderGroup(id)
      .map((item) => item.id)
      .join(", ");
    return `${id}: ${group.role}${models ? ` (${models})` : ""}`;
  });
  const auxiliary = Object.entries(AUXILIARY_MODEL_CATALOG).map(
    ([id, models]) => `${id}: ${models.map((item) => item.id).join(", ")}`
  );
  const directProviders = Object.entries(PROVIDER_MODEL_CATALOG).map(([provider, models]) => {
    const compact = models
      .slice(0, 6)
      .map((item) => item.id)
      .join(", ");
    return `${provider}: ${compact}${models.length > 6 ? ", ..." : ""}`;
  });
  printAgentMessage(
    [
      "Model roles",
      ...roleLines,
      "",
      "Set roles",
      "/route localllm/localllm-fast",
      "/model deepseek/deepseek-v4-pro",
      "/spare openai/gpt-5.4 medium",
      "/wrapper codex cli-default medium",
      "/auxiliary model grsai/nano-banana-2.1",
      "",
      "Provider groups",
      ...groups,
      "",
      "Auxiliary image groups",
      ...auxiliary,
      "",
      "Direct provider models",
      ...directProviders,
    ].join("\n")
  );
}

function compactReasoning(model = {}) {
  const values = Array.isArray(model.reasoning) ? model.reasoning : [];
  if (values.length === 0) return "";
  const preferred = model.id === "gpt-5.4-mini" || model.id === "gpt-5.3-codex-spark" ? "high" : "medium";
  return `${preferred} reasoning`;
}

function isReasoningLevel(value = "") {
  const text = String(value || "").trim().toLowerCase();
  return (
    ["none", "off", "default", "provider-default", "provider_default", "providerdefault", "auto"].includes(text) ||
    Boolean(normalizeReasoningEffort(text))
  );
}

function formatReasoningSuffix(reasoning = "") {
  return ` reasoning=${reasoningEffortLabel(reasoning)}`;
}

function reasoningConfigValue(value = "") {
  const normalized = normalizeReasoningEffort(value);
  return normalized || "provider-default";
}

function modelSelectorGroup(provider, model = {}) {
  if (provider === "localllm") return "LocalLLM";
  if (provider === "deepseek") return "DeepSeek";
  if (provider === "openai") return "OpenAI";
  if (provider === "openrouter") {
    const buckets = {
      openrouter: "OpenRouter",
      "openrouter-openai": "OpenRouter OpenAI",
      "openrouter-anthropic": "OpenRouter Anthropic",
      "openrouter-google": "OpenRouter Google",
      "openrouter-deepseek": "OpenRouter DeepSeek",
      "openrouter-qwen": "OpenRouter Qwen",
      "openrouter-meta": "OpenRouter Meta",
      "openrouter-mistral": "OpenRouter Mistral",
      "openrouter-moonshot": "OpenRouter Moonshot",
      "openrouter-xai": "OpenRouter xAI",
    };
    return buckets[model.bucket] || "OpenRouter";
  }
  if (provider === "qwen") return "Qwen";
  if (provider === "mock") return "Mock";
  if (provider === "venice") {
    if (model.bucket === "venice") return "Venice";
    if (model.bucket === "venice-gpt") return "Venice GPT";
    if (model.bucket === "venice-claude") return "Venice Claude";
    if (model.bucket === "venice-gemma") return "Venice Gemma";
    if (model.bucket === "venice-qwen") return "Venice Qwen";
    return "Venice";
  }
  return provider;
}

const TEXT_MODEL_GROUPS = [
  {
    id: "localllm",
    label: "LocalLLM",
    description: "OpenAI-compatible loopback provider for local-first baseline runs.",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    description: "DeepSeek V4 Flash and Pro defaults.",
  },
  {
    id: "venice",
    label: "Venice",
    description: "Venice 1.2, Venice 1.1, and Gemma 4 Uncensored.",
  },
  {
    id: "openai",
    label: "OpenAI",
    description: "GPT and Codex models with selectable reasoning.",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    description: "OpenRouter auto, free, and coding routers.",
  },
  {
    id: "openrouter-openai",
    label: "OpenRouter OpenAI",
    description: "GPT-family models through OpenRouter.",
  },
  {
    id: "openrouter-anthropic",
    label: "OpenRouter Anthropic",
    description: "Claude Sonnet and Opus models through OpenRouter.",
  },
  {
    id: "openrouter-google",
    label: "OpenRouter Google",
    description: "Gemini and Gemma models through OpenRouter.",
  },
  {
    id: "openrouter-deepseek",
    label: "OpenRouter DeepSeek",
    description: "DeepSeek V4/R1 models through OpenRouter.",
  },
  {
    id: "openrouter-qwen",
    label: "OpenRouter Qwen",
    description: "Qwen Max/Plus/Flash models through OpenRouter.",
  },
  {
    id: "openrouter-meta",
    label: "OpenRouter Meta",
    description: "Meta Llama models through OpenRouter.",
  },
  {
    id: "openrouter-mistral",
    label: "OpenRouter Mistral",
    description: "Mistral and Devstral models through OpenRouter.",
  },
  {
    id: "openrouter-moonshot",
    label: "OpenRouter Moonshot",
    description: "Moonshot/Kimi models through OpenRouter.",
  },
  {
    id: "openrouter-xai",
    label: "OpenRouter xAI",
    description: "xAI Grok models through OpenRouter.",
  },
  {
    id: "venice-gpt",
    label: "Venice GPT",
    description: "OpenAI/GPT-family text models through Venice.",
  },
  {
    id: "venice-gemma",
    label: "Venice Gemma",
    description: "Gemma instruct models through Venice, excluding Gemma 4 Uncensored.",
  },
  {
    id: "venice-claude",
    label: "Venice Claude",
    description: "Claude Sonnet and Opus models through Venice.",
  },
  {
    id: "venice-qwen",
    label: "Venice Qwen",
    description: "Qwen text and coder models through Venice.",
  },
  {
    id: "qwen",
    label: "Qwen",
    description: "DashScope Qwen Plus/Turbo/Max.",
  },
  {
    id: "mock",
    label: "Mock",
    description: "Deterministic local test model.",
  },
];

function modelGroupForSelection(provider, model = {}) {
  if (provider === "venice") return model.bucket || "venice";
  if (provider === "openrouter") return model.bucket || "openrouter";
  return provider;
}

function modelGroupChoices() {
  return TEXT_MODEL_GROUPS.map((group) => ({
    action: "group",
    groupId: group.id,
    label: group.label,
    description: group.description,
  }));
}

function modelsForSelectorGroup(groupId = "") {
  const group = String(groupId || "");
  if (group === "localllm") return (PROVIDER_MODEL_CATALOG.localllm || []).filter((model) => !model.hidden);
  if (group === "deepseek") return (PROVIDER_MODEL_CATALOG.deepseek || []).filter((model) => !model.hidden);
  if (group === "openai") return (PROVIDER_MODEL_CATALOG.openai || []).filter((model) => !model.hidden);
  if (group === "openrouter" || group.startsWith("openrouter-")) {
    return (PROVIDER_MODEL_CATALOG.openrouter || []).filter((model) => !model.hidden && model.bucket === group);
  }
  if (group === "qwen") return (PROVIDER_MODEL_CATALOG.qwen || []).filter((model) => !model.hidden);
  if (group === "mock") return (PROVIDER_MODEL_CATALOG.mock || []).filter((model) => !model.hidden);
  if (group === "venice") {
    const order = ["venice-uncensored-1-2", "venice-uncensored", "gemma-4-uncensored"];
    const byId = new Map((PROVIDER_MODEL_CATALOG.venice || []).filter((model) => !model.hidden).map((model) => [model.id, model]));
    return order.map((id) => byId.get(id)).filter(Boolean);
  }
  if (group.startsWith("venice-")) {
    return (PROVIDER_MODEL_CATALOG.venice || []).filter((model) => !model.hidden && model.bucket === group);
  }
  return [];
}

function providerForSelectorGroup(groupId = "") {
  if (String(groupId).startsWith("venice")) return "venice";
  if (String(groupId).startsWith("openrouter")) return "openrouter";
  return groupId;
}

function textModelRoleChoices(groupId = "") {
  const groups = groupId ? [groupId] : TEXT_MODEL_GROUPS.map((group) => group.id);
  const choices = [];
  for (const groupIdItem of groups) {
    const provider = providerForSelectorGroup(groupIdItem);
    const models = modelsForSelectorGroup(groupIdItem);
    for (const model of models) {
      const group = modelSelectorGroup(provider, model);
      const reasoning = compactReasoning(model);
      const context = model.context ? `${model.context} context` : "";
      const details = [reasoning, context, model.description].filter(Boolean).join("; ");
      choices.push({
        provider,
        model: model.id,
        label: `${group} · ${model.label}`,
        group,
        description: details,
        reasoningDefault: reasoning ? reasoning.split(" ")[0] : "",
        reasoningOptions: Array.isArray(model.reasoning) ? ["", ...model.reasoning] : [],
      });
    }
  }
  return choices;
}

export function modelRoleChoices(role = "main") {
  if (role === "wrapper") return [{ provider: "codex", model: CODEX_CLI_DEFAULT_MODEL, label: "Codex · configured CLI model", group: "Codex",
    description: "Use the existing Codex model configuration without an AgInTi model override.", reasoningDefault: "medium", reasoningOptions: ["low", "medium", "high", "xhigh"] }, ...textModelRoleChoices()];
  if (role !== "auxiliary") return textModelRoleChoices();
  return auxiliaryModelRoleChoices();
}

function auxiliaryGroupChoices() {
  return [
    {
      action: "group",
      groupId: "grsai",
      label: "GRS AI",
      description: "Nano Banana and GPT image models through GRS AI-compatible keys.",
    },
    {
      action: "group",
      groupId: "venice-image",
      label: "Venice Image",
      description: "Venice image, edit, background-removal, Qwen, Wan, Grok, Recraft, Flux routes.",
    },
  ];
}

function auxiliaryProviderForGroup(groupId = "") {
  return groupId === "venice-image" ? "venice" : "grsai";
}

function auxiliaryModelRoleChoices(groupId = "") {
  const groups = groupId ? [groupId] : ["grsai", "venice-image"];
  const choices = [];
  for (const group of groups) {
    const provider = auxiliaryProviderForGroup(group);
    for (const model of AUXILIARY_MODEL_CATALOG[group] || []) {
      choices.push({
        provider,
        model: model.id,
        label: `${group === "venice-image" ? "Venice Image" : "GRS AI"} · ${model.label || model.id}`,
        group,
        description: [model.type, model.price, model.description].filter(Boolean).join("; "),
        auxiliary: true,
      });
    }
  }
  return choices;
}

function providerChoices() {
  return [
    {
      provider: "localllm",
      model: "localllm-fast",
      label: "LocalLLM",
      description: "sibling LocalLLM gateway baseline; no user API key required",
    },
    {
      provider: "deepseek",
      model: "deepseek-flash",
      label: "DeepSeek",
      description: "default smart route with flash/pro roles",
    },
    {
      provider: "openai",
      model: "gpt-5.4",
      label: "OpenAI",
      description: "manual GPT route; use /model for exact model",
    },
    {
      provider: "openrouter",
      model: "openrouter/auto",
      label: "OpenRouter",
      description: "manual multi-provider gateway; use /models for company buckets",
    },
    {
      provider: "venice",
      model: "venice-uncensored-1-2",
      label: "Venice",
      description: "manual Venice route; /venice picks route+main roles",
    },
    {
      provider: "qwen",
      model: "qwen-plus",
      label: "Qwen",
      description: "manual Qwen route",
    },
    {
      provider: "mock",
      model: "mock-agent",
      label: "Mock local",
      description: "deterministic offline smoke-test provider",
    },
  ];
}

function modelChoiceLine(option) {
  if (option.action === "disable") return `${option.label}  ${option.description}`;
  if (option.action === "group" || option.action === "reasoning") return `${option.label}  ${option.description}`;
  return `${option.label}  ${option.provider}/${option.model}  ${option.description}`;
}

function clearSelector(lineCount) {
  for (let index = 0; index < lineCount; index += 1) {
    output.write("\x1b[1A\r\x1b[2K");
  }
}

function clearSelectorSequence(lineCount) {
  return Array.from({ length: Math.max(lineCount, 0) }, () => "\x1b[1A\r\x1b[2K").join("");
}

export function selectorVisibleWindow(optionCount = 0, selectedIndex = 0, height = terminalHeight()) {
  const count = Math.max(Number(optionCount) || 0, 0);
  const maxRows = Math.max(4, Math.min(8, Math.floor(Math.max(Number(height) || 24, 10) * 0.36)));
  if (count <= maxRows) {
    return { start: 0, end: count, topHidden: 0, bottomHidden: 0 };
  }
  const selected = clamp(selectedIndex, 0, count - 1);
  const half = Math.floor(maxRows / 2);
  const start = clamp(selected - half, 0, count - maxRows);
  const end = Math.min(start + maxRows, count);
  return {
    start,
    end,
    topHidden: start,
    bottomHidden: count - end,
  };
}

function renderSelector({ title, subtitle, options, selectedIndex, lineCount = 0 }) {
  const width = Math.min(Math.max(terminalWidth() - 2, 60), 110);
  const bodyWidth = width - 4;
  const safeTitle = compactLine(title, bodyWidth);
  const safeSubtitle = compactLine(subtitle, bodyWidth);
  const visible = selectorVisibleWindow(options.length, selectedIndex, terminalHeight());
  const optionRows = [];
  if (visible.topHidden > 0) {
    optionRows.push(`│ ${padVisible(color(`  ... ${visible.topHidden} earlier option${visible.topHidden === 1 ? "" : "s"}`, ansi.dim), bodyWidth)} │`);
  }
  for (let index = visible.start; index < visible.end; index += 1) {
    const option = options[index];
    const marker = index === selectedIndex ? ">" : " ";
    const rendered = `${marker} ${compactLine(modelChoiceLine(option), bodyWidth - 2)}`;
    optionRows.push(`│ ${padVisible(index === selectedIndex ? color(rendered, ansi.userBg, ansi.bold) : rendered, bodyWidth)} │`);
  }
  if (visible.bottomHidden > 0) {
    optionRows.push(`│ ${padVisible(color(`  ... ${visible.bottomHidden} later option${visible.bottomHidden === 1 ? "" : "s"}`, ansi.dim), bodyWidth)} │`);
  }
  const rows = [
    `╭${"─".repeat(width - 2)}╮`,
    `│ ${padVisible(safeTitle, bodyWidth)} │`,
    `│ ${padVisible(safeSubtitle, bodyWidth)} │`,
    `├${"─".repeat(width - 2)}┤`,
    ...optionRows,
    `╰${"─".repeat(width - 2)}╯`,
  ];
  output.write(`${lineCount > 0 ? clearSelectorSequence(lineCount) : ""}${rows.join("\n")}\n`);
  return rows.length;
}

const SELECTOR_BACK = Symbol("selector-back");

function isSelectorBack(value) {
  return value === SELECTOR_BACK;
}

function selectModelChoice({ title, subtitle, options, initialIndex = 0, escapeValue = null }) {
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== "function") return Promise.resolve(null);
  return new Promise((resolve) => {
    emitKeypressEvents(input);
    const wasRaw = Boolean(input.isRaw);
    const startedAt = Date.now();
    let selectedIndex = clamp(initialIndex, 0, Math.max(options.length - 1, 0));
    let lineCount = 0;
    const cleanup = () => {
      input.off("keypress", handler);
      if (typeof input.setRawMode === "function") input.setRawMode(wasRaw);
      input.pause();
      output.write(ansi.cursorShow);
    };
    const redraw = () => {
      lineCount = renderSelector({ title, subtitle, options, selectedIndex, lineCount });
    };
    const finish = (value) => {
      if (lineCount > 0) clearSelector(lineCount);
      cleanup();
      resolve(value);
    };
    const handler = (_str = "", key = {}) => {
      if (key.ctrl && key.name === "c") {
        finish(null);
        return;
      }
      if (key.name === "escape") {
        finish(escapeValue);
        return;
      }
      if (key.name === "up" || key.name === "left") {
        selectedIndex = (selectedIndex - 1 + options.length) % options.length;
        redraw();
        return;
      }
      if (key.name === "down" || key.name === "right" || key.name === "tab") {
        selectedIndex = (selectedIndex + 1) % options.length;
        redraw();
        return;
      }
      if (key.name === "return" || key.name === "enter" || key.sequence === "\r" || key.sequence === " ") {
        if (Date.now() - startedAt < 120) return;
        finish(options[selectedIndex]);
      }
    };
    input.resume();
    input.setRawMode(true);
    input.on("keypress", handler);
    output.write(ansi.cursorHide);
    redraw();
  });
}

async function pickModelRole(role, state) {
  const currentProvider =
    role === "route"
      ? state.routeProvider || "deepseek"
      : role === "spare"
        ? state.spareProvider || "localllm"
        : role === "auxiliary"
          ? state.auxiliaryProvider || "grsai"
          : state.mainProvider || state.provider || "localllm";
  const currentModel =
    role === "route"
      ? state.routeModel || "localllm-fast"
      : role === "spare"
        ? state.spareModel || "localllm-deep"
        : role === "auxiliary"
          ? state.auxiliaryModel || defaultAuxiliaryModel(state.auxiliaryProvider)
          : state.mainModel || "localllm-deep";

  const groupOptions = role === "auxiliary" ? auxiliaryGroupChoices() : modelGroupChoices();
  const currentModelEntry =
    role === "auxiliary"
      ? modelRoleChoices("auxiliary").find((item) => item.provider === currentProvider && item.model === currentModel)
      : modelRoleChoices(role).find((item) => item.provider === currentProvider && item.model === currentModel);
  const currentGroup = currentModelEntry?.group || currentProvider;
  let selected = null;
  let selectedReasoning = "";
  let initialGroupIndex = Math.max(
    groupOptions.findIndex((item) => item.groupId === currentGroup),
    0
  );

  while (!selected) {
    const group = await selectModelChoice({
      title:
        role === "route"
          ? "Select route model family"
          : role === "spare"
            ? "Select spare model family"
            : role === "auxiliary"
              ? "Select auxiliary provider"
              : "Select main model family",
      subtitle: "First choose a provider family. Up/Down/Left/Right selects, Enter confirms, Esc cancels.",
      options: groupOptions,
      initialIndex: initialGroupIndex,
    });
    if (!group) return false;
    initialGroupIndex = Math.max(
      groupOptions.findIndex((item) => item.groupId === group.groupId),
      0
    );

    const options = role === "auxiliary" ? auxiliaryModelRoleChoices(group.groupId) : textModelRoleChoices(group.groupId);
    let initialModelIndex = Math.max(
      options.findIndex((item) => item.provider === currentProvider && item.model === currentModel),
      0
    );

    while (!selected) {
      const modelSelection = await selectModelChoice({
        title:
          role === "route"
            ? `Select route model: ${group.label}`
            : role === "spare"
              ? `Select spare model: ${group.label}`
              : role === "auxiliary"
                ? `Select auxiliary model: ${group.label}`
                : `Select main model: ${group.label}`,
        subtitle:
          role === "auxiliary"
            ? "Choose the image/edit auxiliary model. Enter confirms, Esc goes back."
            : "Choose the text model. OpenAI choices ask for reasoning next. Esc goes back.",
        options,
        initialIndex: initialModelIndex,
        escapeValue: SELECTOR_BACK,
      });
      if (isSelectorBack(modelSelection)) break;
      if (!modelSelection) return false;
      initialModelIndex = Math.max(
        options.findIndex((item) => item.provider === modelSelection.provider && item.model === modelSelection.model),
        0
      );

      selectedReasoning = modelSelection.reasoningDefault || "";
      if (Array.isArray(modelSelection.reasoningOptions) && modelSelection.reasoningOptions.length > 0) {
        const currentReasoning =
          role === "route"
            ? state.routeReasoning || selectedReasoning || ""
            : role === "spare"
              ? state.spareReasoning || selectedReasoning || "medium"
              : state.mainReasoning || selectedReasoning || "";
        const reasoningOptions = modelSelection.reasoningOptions.map((level) => ({
          action: "reasoning",
          label: reasoningEffortLabel(level),
          value: reasoningConfigValue(level),
          description: level
            ? `${modelSelection.label} with ${level} reasoning`
            : `Omit reasoning effort and let the provider or gateway default for ${modelSelection.label}`,
        }));
        const reasoning = await selectModelChoice({
          title: `Select reasoning: ${modelSelection.label}`,
          subtitle: "Up/Down selects reasoning effort. Enter confirms, Esc goes back.",
          options: reasoningOptions,
          initialIndex: Math.max(
            reasoningOptions.findIndex((item) => item.value === currentReasoning),
            reasoningOptions.findIndex((item) => item.value === selectedReasoning),
            0
          ),
          escapeValue: SELECTOR_BACK,
        });
        if (isSelectorBack(reasoning)) continue;
        if (!reasoning) return false;
        selectedReasoning = reasoningConfigValue(reasoning.value);
      }
      selected = modelSelection;
    }
  }

  state.routingMode = "smart";
  state.provider = role === "spare" ? state.provider || "localllm" : selected.provider || "localllm";
  state.model = "";
  if (role === "route") {
    state.routeProvider = selected.provider;
    state.routeModel = selected.model;
    state.routeReasoning = selectedReasoning;
    printSystemLine(`route=${state.routeProvider}/${state.routeModel}${formatReasoningSuffix(state.routeReasoning)}`);
  } else if (role === "spare") {
    state.spareProvider = selected.provider;
    state.spareModel = selected.model;
    state.spareReasoning = selectedReasoning;
    printSystemLine(`spare=${state.spareProvider}/${state.spareModel}${formatReasoningSuffix(state.spareReasoning)}`);
  } else if (role === "auxiliary") {
    state.auxiliaryProvider = selected.provider;
    state.auxiliaryModel = selected.model;
    state.allowAuxiliaryTools = true;
    printSystemLine(`auxiliary=${state.auxiliaryProvider}/${state.auxiliaryModel}`);
  } else {
    state.mainProvider = selected.provider;
    state.mainModel = selected.model;
    state.mainReasoning = selectedReasoning;
    printSystemLine(`main=${state.mainProvider}/${state.mainModel}${formatReasoningSuffix(state.mainReasoning)}`);
  }
  return true;
}

async function pickVeniceRouteAndMain(state) {
  const options = veniceTextModelChoices();
  let routeIndex = Math.max(
    options.findIndex((item) => item.provider === state.routeProvider && item.model === state.routeModel),
    0
  );
  while (true) {
    const route = await selectModelChoice({
      title: "Select Venice route model",
      subtitle: "Route handles planning and short turns. Up/Down selects, Enter confirms, Esc cancels.",
      options,
      initialIndex: routeIndex,
    });
    if (!route) return false;
    routeIndex = Math.max(
      options.findIndex((item) => item.provider === route.provider && item.model === route.model),
      0
    );
    if (route.action === "disable") {
      useDeepSeekDefaults(state);
      printSystemLine(`venice=off routing=smart route=${state.routeProvider}/${state.routeModel} main=${state.mainProvider}/${state.mainModel}`);
      return true;
    }

    const mainIndex = Math.max(
      options.findIndex((item) => item.action !== "disable" && item.provider === state.mainProvider && item.model === state.mainModel),
      options.findIndex((item) => item.action !== "disable" && item.model === route.model),
      0
    );
    const main = await selectModelChoice({
      title: "Select Venice main model",
      subtitle: "Main handles complex work. Up/Down selects, Enter confirms, Esc goes back.",
      options,
      initialIndex: mainIndex,
      escapeValue: SELECTOR_BACK,
    });
    if (isSelectorBack(main)) continue;
    if (!main) return false;
    if (main.action === "disable") {
      useDeepSeekDefaults(state);
      printSystemLine(`venice=off routing=smart route=${state.routeProvider}/${state.routeModel} main=${state.mainProvider}/${state.mainModel}`);
      return true;
    }

    useVeniceModels(state, route.model, main.model);
    printSystemLine(`venice=on routing=smart route=venice/${state.routeModel} main=venice/${state.mainModel}`);
    return true;
  }
}

async function pickProvider(state) {
  const options = providerChoices();
  const currentProvider = state.provider || "localllm";
  const initialIndex = Math.max(
    options.findIndex((item) => item.provider === currentProvider),
    0
  );
  const selected = await selectModelChoice({
    title: "Select provider",
    subtitle: "Up/Down/Left/Right selects, Enter confirms, Esc cancels.",
    options,
    initialIndex,
  });
  if (!selected) return false;

  state.provider = selected.provider;
  state.model = selected.model;
  state.routingMode = selected.provider === "localllm" || selected.provider === "deepseek" ? "smart" : "manual";
  printSystemLine(`provider=${state.provider} model=${state.model} routing=${state.routingMode}`);
  return true;
}

async function maybeOnboardDeepSeekKey(state) {
  if (!shouldPromptForDeepSeek(state, process.cwd())) return;

  printAgentMessage(
    [
      "No main model API key is configured for this account or project.",
      "Choose DeepSeek, OpenAI, OpenRouter, Qwen, or Venice, then paste a key to save account-wide in `~/.agintiflow/.env` with 0600 permissions.",
      "Use `aginti auth --project` when a project needs an override in `.aginti/.env`.",
      "After that, you can optionally paste the auxiliary image key. Press Esc to skip.",
    ].join("\n")
  );
  const result = await runAuthWizard(process.cwd(), { provider: state.provider || "", includeAuxiliary: true });
  applyAuthWizardResult(result, state);
  if (result.saved.some((item) => item.provider !== "grsai")) {
    return;
  }

  state.provider = "mock";
  state.routingMode = "manual";
  state.model = "mock-agent";
  printAgentMessage("No main key saved. Continuing in local mock mode. Use `/auth` later to save DeepSeek, OpenAI, OpenRouter, Qwen, or Venice.");
}

export function applyAuthWizardState(result = {}, state = null) {
  if (state) {
    const saved = Array.isArray(result.saved) ? result.saved : [];
    const main = saved.find((item) => item.provider !== "grsai");
    if (main) {
      state.provider = main.provider;
      if (state.routingMode === "manual" && state.model === "mock-agent") {
        state.routingMode = "smart";
        state.model = "";
      }
    }
  }
  return state;
}

function applyAuthWizardResult(result, state = null) {
  applyAuthWizardState(result, state);
  if (result.saved.length > 0) {
    printAgentMessage(
      result.saved
        .map((item) => `Saved ${item.keyName} to ${item.scope === "project" ? "project-local ignored env" : "account-wide ignored env"}. Raw key was not printed.`)
        .join("\n")
    );
  } else {
    printAgentMessage("No key saved.");
  }
}

async function promptAndSaveProviderKey(provider = "", state = null) {
  const canonical = normalizeAuthProvider(provider || "", "");
  const result = await runAuthWizard(process.cwd(), { provider: canonical, includeAuxiliary: canonical !== "grsai" });
  applyAuthWizardResult(result, state);
}

function buildReviewPrompt(focus = "") {
  const target = String(focus || "").trim();
  return [
    target ? `Review focus: ${target}` : "Review focus: current repository state, especially local changes if any.",
    "",
    "Run a bounded, evidence-based code review of this workspace. Default to read-only review; do not edit files unless the review focus explicitly asks for fixes.",
    "",
    "Review operating loop:",
    "1. Start with `git status --short`, `git diff --stat`, and project metadata. If git is unavailable, say so and continue from manifests.",
    "2. Read only the highest-signal context first: AGINTI.md/AGENTS.md/README, package/build manifests, entry points, tests, and files changed in git diff.",
    "3. Use `inspect_project`, `search_files`, and targeted `read_file`; avoid full-tree dumps. Prefer precise symbol/error searches over opening many files.",
    "4. Exclude generated, vendored, binary, cache, and large artifact paths: .git, node_modules, vendor, dist, build, out, target, coverage, .next, .turbo, .venv, __pycache__, .pytest_cache, .aginti-sessions, .sessions, artifacts, images/videos/PDFs unless directly relevant.",
    "5. Context budget: at most two discovery passes; at most 12 primary files read initially; expand only when a concrete risk requires neighboring code.",
    "6. Check likely validation commands from manifests, but run only focused non-destructive checks when useful. Bound shell checks with `timeout 30s ...` when available, avoid broad watch/dev commands, and do not install packages or run long broad suites unless clearly justified.",
    "7. Stop when you have enough evidence. Do not keep scanning just because more files exist.",
    "",
    "Final answer format:",
    "- Findings first, ordered by severity, with file/line references or exact evidence. Focus on bugs, regressions, security issues, data loss, broken UX/API behavior, and missing tests.",
    "- If no findings, state that clearly and list residual risks or unrun checks.",
    "- Then include a short `Files inspected` and `Checks run` section. Keep summary secondary and concise.",
  ].join("\n");
}

async function handleCommand(line, state, packageDir) {
  const [rawCommand, ...rest] = line.slice(1).trim().split(/\s+/);
  const command = resolveSlashCommand(rawCommand);
  const value = rest.join(" ").trim();

  if (!command || command === "help" || command === "?") {
    printHelp();
    return true;
  }
  if (command === "exit" || command === "quit" || command === "q") return false;
  if (command === "safe" || command === "normal" || command === "danger") {
    setPermissionMode(state, command);
    return true;
  }
  if (command === "status") {
    printStatus(state);
    const keys = providerKeyStatus(process.cwd());
    printSystemLine(
      `keys localllm=${keys.localllm ? "available" : "missing"} deepseek=${keys.deepseek ? "available" : "missing"} openai=${keys.openai ? "available" : "missing"} openrouter=${
        keys.openrouter ? "available" : "missing"
      } grsai=${
        keys.grsai ? "available" : "missing"
      } qwen=${keys.qwen ? "available" : "missing"} venice=${keys.venice ? "available" : "missing"}`
    );
    return true;
  }
  if (command === "webapp" || command === "web") {
    const words = value.split(/\s+/).filter(Boolean);
    const action = words.find((word) => ["start", "stop", "restart", "reuse", "enable", "disable", "status"].includes(word.toLowerCase()))?.toLowerCase() || "start";
    const restart = words.some((word) => word.toLowerCase() === "restart");
    const portValue = words.find((word) => /^\d+$/.test(word));
    const port = Number(portValue) || Number(process.env.AGINTI_WEB_PORT || process.env.PORT || 3210);
    const webOptions = {
      packageDir,
      cwd: state.commandCwd || process.cwd(),
      host: process.env.AGINTI_WEB_HOST || process.env.HOST || "127.0.0.1",
      preferredPort: port,
    };
    if (action === "enable" || action === "disable" || action === "status") {
      const preference =
        action === "status"
          ? await readWebAppPreference()
          : await writeWebAppPreference({ autoStart: action === "enable" });
      printSystemLine(`webapp auto-start=${preference.autoStart ? "enabled" : "disabled"}`);
      if (!preference.autoStart) printSystemLine("webapp disabled for future starts; use /webapp stop to stop a running webapp");
      return true;
    }
    printSystemLine(action === "stop" ? "webapp=stopping" : restart ? "webapp=restarting" : "webapp=starting");
    const result = await (action === "stop"
      ? stopAgintiWebApp(webOptions)
      : ensureAgintiWebApp({
          ...webOptions,
          language: state.language,
          restart,
          respectAutoStartDisable: false,
        })
    ).catch((error) => ({ ok: false, error: error instanceof Error ? error.message : String(error), url: "" }));
    if (result.ok) {
      const stateLabel = result.stopped
        ? action === "stop"
          ? "stopped"
          : result.restarted
            ? "restarted"
            : "started"
        : action === "stop" && result.alreadyStopped
          ? "already stopped"
          : result.restarted
            ? "restarted"
            : result.reused
              ? "reused"
              : "started";
      state.webAppUrl = action === "stop" ? "" : result.url;
      state.webAppNotice = action === "stop" ? "webapp stopped - use /webapp to start it again" : "";
      printSystemLine(`webapp=${result.url} ${stateLabel}`);
    } else {
      state.webAppUrl = "";
      state.webAppNotice = `webapp unavailable - use /webapp to retry; error: ${compactLine(result.error || "unknown", 72)}`;
      printSystemLine(state.webAppNotice);
    }
    return true;
  }
  if (command === "agentlink" || command === "link" || command === "agents") {
    const argv = value ? value.split(/\s+/).filter(Boolean) : ["status"];
    const result = await agentLinkCliCommand(argv, { cwd: state.commandCwd || process.cwd() });
    if (result.ok === false) printSystemLine(`agentlink error: ${result.error || "unknown error"}`);
    else printAgentMessage(formatAgentLinkCliResult(result));
    return true;
  }
  if (command === "language" || command === "lang") {
    if (!value) {
      printSystemLine(tr("languageSet", { language: state.language || cliLanguage, label: languageLabel(state.language || cliLanguage) }));
      printAgentMessage(tr("languageUsage"));
      return true;
    }
    const nextLanguage = resolveLanguage(value);
    state.language = nextLanguage;
    setCliLanguage(nextLanguage);
    printSystemLine(tr("languageSet", { language: nextLanguage, label: languageLabel(nextLanguage) }));
    return true;
  }
  if (command === "api") {
    try {
      const { personalApiCommand } = await import("./personal-api-cli.js");
      await personalApiCommand(rest);
    } catch (error) {
      printSystemLine(error.message);
    }
    return true;
  }
  if (command === "login" || command === "auth") {
    await promptAndSaveProviderKey(value || "deepseek", state);
    return true;
  }
  if (command === "instructions" || command === "memory") {
    if (value === "templates") {
      printAgentMessage(`Available AGINTI.md templates:\n${formatInstructionTemplateList()}`);
      return true;
    }
    if (value === "init" || value.startsWith("init ")) {
      const template = parseInitTemplateValue(value.replace(/^init\b\s*/, ""));
      const result = await initProject(process.cwd(), { template });
      printAgentMessage(`AGINTI.md ready at ${result.instructionsPath}\ntemplate=${result.template}`);
      return true;
    }
    const instructions = await readProjectInstructions(process.cwd(), { maxBytes: 4000 });
    if (!instructions.exists) {
      printAgentMessage("No AGINTI.md found. Run `/init` or `/instructions init` to create editable project instructions.");
      return true;
    }
    printAgentMessage(
      [
        `AGINTI.md: ${instructions.path}${instructions.truncated ? " (preview truncated)" : ""}`,
        "",
        instructions.content.trim() || "(empty)",
        "",
        "To edit it, ask normally: update AGINTI.md to remember that tests use pytest.",
      ].join("\n")
    );
    return true;
  }
  if (command === "auxiliary") {
    const action = value || "status";
    if (action === "status") {
      const keys = providerKeyStatus(process.cwd());
      printAgentMessage(
        [
          `Auxiliary tools: ${state.allowAuxiliaryTools ? "on" : "off"}`,
          `Image generation: ${keys.grsai ? "GRSAI key available" : "missing GRSAI key"}`,
          `Venice image: ${keys.venice ? "Venice key available" : "missing Venice key"}`,
          `Selected auxiliary: ${state.auxiliaryProvider || "grsai"}/${state.auxiliaryModel || defaultAuxiliaryModel(state.auxiliaryProvider)}`,
          "Use `/auxiliary model` for the two-level selector, `/auxiliary grsai` or `/auxiliary venice` to paste a key, `/auxiliary image`, or `/auxiliary off`.",
        ].join("\n")
      );
      return true;
    }
    if (action === "select") {
      const changed = await pickModelRole("auxiliary", state);
      if (!changed) printSystemLine(`auxiliary=${state.auxiliaryProvider || "grsai"}/${state.auxiliaryModel || defaultAuxiliaryModel(state.auxiliaryProvider)}`);
      return true;
    }
    if (action === "on") {
      state.allowAuxiliaryTools = true;
      printSystemLine("auxiliary=on");
      return true;
    }
    if (action === "off") {
      state.allowAuxiliaryTools = false;
      printSystemLine("auxiliary=off");
      return true;
    }
    if (action === "image") {
      state.allowAuxiliaryTools = true;
      state.taskProfile = "image";
      printSystemLine("auxiliary=on profile=image");
      return true;
    }
    if (action.startsWith("model")) {
      const modelValue = action.replace(/^model\s*/, "");
      if (!modelValue.trim() && input.isTTY && output.isTTY && typeof input.setRawMode === "function") {
        const changed = await pickModelRole("auxiliary", state);
        if (!changed) printSystemLine(`auxiliary=${state.auxiliaryProvider || "grsai"}/${state.auxiliaryModel || defaultAuxiliaryModel(state.auxiliaryProvider)}`);
        return true;
      }
      const selected = parseProviderModel(modelValue, state.auxiliaryProvider || "grsai");
      state.auxiliaryProvider = selected.provider === "venice-image" ? "venice" : selected.provider || "grsai";
      state.auxiliaryModel = selected.model || state.auxiliaryModel || defaultAuxiliaryModel(state.auxiliaryProvider);
      printSystemLine(`auxiliary=${state.auxiliaryProvider}/${state.auxiliaryModel}`);
      return true;
    }
    if (["grsai", "venice", "login", "key", "token"].includes(action)) {
      await promptAndSaveProviderKey(action === "venice" ? "venice" : "grsai", state);
      return true;
    }
    printAgentMessage("Usage: /auxiliary [status|select|grsai|venice|model [grsai/nano-banana-2.1]|on|off|image]");
    return true;
  }
  if (command === "aaps") {
    const [action = "status", ...aapsArgs] = value.split(/\s+/).filter(Boolean);
    const normalizedAction = String(action || "status").toLowerCase();
    if (normalizedAction === "on" || normalizedAction === "auto") {
      state.taskProfile = "aaps";
      state.aapsMode = normalizedAction;
      state.maxSteps = Math.max(state.maxSteps, 36);
      printSystemLine(`aaps=${normalizedAction} profile=aaps maxSteps=${state.maxSteps}`);
      printAgentMessage("AAPS mode enabled. Use `/aaps init`, `/aaps validate`, `/aaps compile`, or write normal requests about .aaps workflows.");
      return true;
    }
    if (normalizedAction === "off") {
      state.taskProfile = "auto";
      state.aapsMode = "off";
      printSystemLine("aaps=off profile=auto");
      return true;
    }
    try {
      const result = await runAapsAction(normalizedAction, aapsArgs, {
        cwd: state.commandCwd || process.cwd(),
        packageDir,
      });
      printAgentMessage(formatAapsResult(result));
      if (result.ok === false && result.error) {
        printSystemLine(`aaps=failed ${result.error}`);
      }
    } catch (error) {
      printAgentMessage(error instanceof Error ? error.message : String(error));
    }
    return true;
  }
  if (command === "mcp") {
    const args = value ? value.split(/\s+/).filter(Boolean) : ["status"];
    const action = String(args[0] || "status").toLowerCase();
    if (action === "on") {
      state.allowMcpTools = true;
      printSystemLine("mcp=on");
      return true;
    }
    if (action === "off") {
      state.allowMcpTools = false;
      printSystemLine("mcp=off");
      return true;
    }
    const config = loadConfig(
      {
        ...state,
        goal: "mcp",
        commandCwd: state.commandCwd || process.cwd(),
        allowShellTool: state.allowShellTool ?? true,
        allowFileTools: state.allowFileTools ?? true,
        allowMcpTools: state.allowMcpTools ?? true,
      },
      { packageDir, baseDir: state.commandCwd || process.cwd() }
    );
    try {
      const result = await mcpCliCommand(args, config);
      printAgentMessage(formatMcpCliResult(result));
      if (result.ok === false && result.error) printSystemLine(`mcp=failed ${result.error}`);
    } catch (error) {
      printAgentMessage(error instanceof Error ? error.message : String(error));
    }
    return true;
  }
  if (command === "new") {
    state.sessionId = "";
    state.runtimeSnapshot = null;
    state.runtimeRevision = 0;
    printAgentMessage("Next message will start a new session.");
    return true;
  }
  if (command === "resume") {
    const selected = !value || value === "latest" ? await latestSession() : { sessionId: value };
    if (!selected?.sessionId) {
      printAgentMessage("No project-local sessions found. Use /new or type a request to start one.");
      return true;
    }
    try {
      await hydrateInteractiveSessionRuntime(state, selected.sessionId);
      printAgentMessage(
        `${!value || value === "latest" ? "Resuming latest " : "Resuming "}${
          selected.provider ? formatSessionLine(selected) : state.sessionId
        }\nruntime revision=${state.runtimeRevision} provider=${state.provider}/${state.model}`
      );
      await printResumeHistory(state);
    } catch (error) {
      printAgentMessage(error instanceof Error ? error.message : String(error));
    }
    return true;
  }
  if (command === "sessions") {
    const sessions = await listProjectSessions(process.cwd(), 20);
    if (sessions.length === 0) printAgentMessage("No project-local sessions found.");
    else {
      printAgentMessage(
        sessions
          .map((session) => {
            const goal = session.goal ? ` ${session.goal.slice(0, 80)}` : "";
            return `${session.sessionId} ${session.provider}/${session.model} ${session.updatedAt}${goal}`;
          })
          .join("\n")
      );
    }
    return true;
  }
  if (command === "review") {
    const previousProfile = state.taskProfile;
    const previousMaxSteps = state.maxSteps;
    try {
      state.taskProfile = "review";
      state.maxSteps = Math.max(state.maxSteps, 32);
      await runPrompt(buildReviewPrompt(value), state, packageDir);
    } finally {
      state.taskProfile = previousProfile;
      state.maxSteps = previousMaxSteps;
    }
    return true;
  }
  if (command === "rename") {
    if (!state.sessionId) {
      printAgentMessage("No active session to rename. Start or resume a session first.");
      return true;
    }
    const title = value === "auto" || !value ? autoSessionTitle(state) : value;
    try {
      const result = await renameProjectSession(process.cwd(), state.sessionId, title);
      printSystemLine(`session=${result.sessionId} title=${result.title}`);
    } catch (error) {
      printAgentMessage(error instanceof Error ? error.message : String(error));
    }
    return true;
  }
  if (command === "skills" || command === "skill") {
    const skills = value
      ? selectSkillsForGoal(value, { taskProfile: "auto", limit: 12, includeBody: false, projectRoot: state.commandCwd || process.cwd() })
      : listSkills({ includeBody: false, projectRoot: state.commandCwd || process.cwd() });
    if (skills.length === 0) {
      printAgentMessage("No matching skills found.");
      return true;
    }
    printAgentMessage(
      skills
        .map((skill) =>
          [
            `${skill.id}: ${skill.label}`,
            `  ${skill.description}`,
            skill.triggers?.length ? `  triggers: ${skill.triggers.join(", ")}` : "",
            skill.tools?.length ? `  tools: ${skill.tools.join(", ")}` : "",
          ]
            .filter(Boolean)
            .join("\n")
        )
        .join("\n\n")
    );
    return true;
  }
  if (command === "skillmesh" || command === "skillsync") {
    if (!value && input.isTTY && output.isTTY && typeof input.setRawMode === "function") {
      const config = await loadSkillMeshConfig();
      const options = skillMeshModeChoices();
      const selected = await selectModelChoice({
        title: "Skill Mesh",
        subtitle: "Strict skill sharing. Up/Down selects, Enter confirms, Esc cancels.",
        options,
        initialIndex: Math.max(
          options.findIndex((item) => item.value === config.mode),
          0
        ),
        escapeValue: null,
      });
      if (!selected) {
        printSystemLine(`skillmesh=${config.mode}`);
        return true;
      }
      const next = await setSkillMeshMode(selected.value);
      printSystemLine(`skillmesh=${next.mode}`);
      printAgentMessage(formatSkillMeshStatus(next));
      return true;
    }
    try {
      await handleSkillMeshCommand(value ? value.split(/\s+/).filter(Boolean) : ["status"]);
    } catch (error) {
      printAgentMessage(error instanceof Error ? error.message : String(error));
    }
    return true;
  }
  if (command === "profile") {
    state.taskProfile = normalizeTaskProfile(value || "auto");
    state.maxSteps = Math.max(state.maxSteps, defaultMaxStepsForProfile(state.taskProfile));
    printSystemLine(`profile=${state.taskProfile}`);
    return true;
  }
  if (command === "image-read") {
    const rawParts = value.split(/\s+/).filter(Boolean);
    const providerFlag = ["--codex", "--openai"].includes(rawParts[0]) ? rawParts.shift() : "";
    const provider = providerFlag ? providerFlag.replace(/^--/, "") : "";
    const [target, ...questionParts] = rawParts;
    if (!target) {
      printAgentMessage("Usage: /image-read [--codex|--openai] <workspace-image-path-or-url> [question]");
      return true;
    }
    const previousProfile = state.taskProfile;
    const previousMaxSteps = state.maxSteps;
    const previousWrapperTools = state.allowWrapperTools;
    const previousHostedImagePerception = state.allowHostedImagePerception;
    try {
      state.taskProfile = "image";
      state.maxSteps = Math.max(state.maxSteps, 12);
      if (provider === "codex") state.allowWrapperTools = true;
      if (provider === "openai") state.allowHostedImagePerception = true;
      await runPrompt(
        [
          `Use the read_image tool on ${target}.`,
          provider ? `Use read_image provider=${provider}.` : "Use read_image provider=auto and keep the active provider boundary.",
          questionParts.length ? `Question: ${questionParts.join(" ")}` : "Question: describe the image accurately and report visible text, issues, and uncertainty.",
          "Do not infer from the filename. Report the read_image JSON and Markdown artifact paths.",
        ].join("\n"),
        state,
        packageDir
      );
    } finally {
      state.taskProfile = previousProfile;
      state.maxSteps = previousMaxSteps;
      state.allowWrapperTools = previousWrapperTools;
      state.allowHostedImagePerception = previousHostedImagePerception;
    }
    return true;
  }
  if (command === "web-research") {
    if (!value) {
      printAgentMessage("Usage: /web-research <query>");
      return true;
    }
    const previousProfile = state.taskProfile;
    const previousMaxSteps = state.maxSteps;
    try {
      state.taskProfile = "research";
      state.maxSteps = Math.max(state.maxSteps, 18);
      await runPrompt(
        [
          "Use the web_research tool for this query. Prefer mode=snippets unless hosted OpenAI web research is explicitly needed.",
          `Query: ${value}`,
          "Return a concise answer with source URLs and the web_research artifact path.",
        ].join("\n"),
        state,
        packageDir
      );
    } finally {
      state.taskProfile = previousProfile;
      state.maxSteps = previousMaxSteps;
    }
    return true;
  }
  if (command === "deep-research") {
    const parts = value.split(/\s+/).filter(Boolean);
    const requestedDepth = ["quick", "standard", "deep"].includes(String(parts[0] || "").toLowerCase())
      ? String(parts.shift()).toLowerCase()
      : "standard";
    const query = parts.join(" ").trim();
    if (!query) {
      printAgentMessage("Usage: /deep-research [quick|standard|deep] <query>");
      return true;
    }
    const previousProfile = state.taskProfile;
    const previousMaxSteps = state.maxSteps;
    try {
      state.taskProfile = "research";
      state.maxSteps = Math.max(state.maxSteps, requestedDepth === "deep" ? 30 : 24);
      await runPrompt(
        [
          `Use deep_research depth=${requestedDepth} and sourcePolicy=primary for this question.`,
          `Query: ${query}`,
          "Use the active provider. Preserve the research ID, coverage/citation audit, JSON artifact, and readable Markdown report.",
          "Return the concise substantive answer with citations and report path, not internal execution logs.",
        ].join("\n"),
        state,
        packageDir
      );
    } finally {
      state.taskProfile = previousProfile;
      state.maxSteps = previousMaxSteps;
    }
    return true;
  }
  if (command === "research-wrapper") {
    const parts = value.split(/\s+/).filter(Boolean);
    const action = String(parts[0] || "status").toLowerCase();
    if (action === "off") {
      state.allowWrapperTools = false;
      printSystemLine("researchWrapper=off wrappers=off");
      return true;
    }
    if (action === "on" || action === "status") {
      if (action === "on") state.allowWrapperTools = true;
      printAgentMessage(
        [
          `Research wrapper: ${state.allowWrapperTools ? "on" : "off"}`,
          `Wrapper: ${state.preferredWrapper || "codex"}`,
          `Model: ${state.wrapperModel || "gpt-5.4-mini"}`,
          `Reasoning: ${state.wrapperReasoning || "medium"}`,
          "Use `/research-wrapper gpt-5.4-mini medium` to set the wrapper model/reasoning, or `/research-wrapper off` to disable wrappers.",
        ].join("\n")
      );
      return true;
    }
    state.allowWrapperTools = true;
    state.preferredWrapper = "codex";
    state.wrapperModel = parts[0] || "gpt-5.4-mini";
    state.wrapperReasoning = parts[1] || "medium";
    printSystemLine(`researchWrapper=on wrapper=codex model=${state.wrapperModel} reasoning=${state.wrapperReasoning}`);
    return true;
  }
  if (command === "web-search") {
    state.allowWebSearch = value !== "off";
    printSystemLine(`webSearch=${state.allowWebSearch ? "on" : "off"}`);
    return true;
  }
  if (command === "scouts") {
    if (value === "off") {
      state.allowParallelScouts = false;
    } else {
      state.allowParallelScouts = true;
      const count = Number(value);
      if (Number.isFinite(count) && count > 0) state.parallelScoutCount = Math.min(Math.max(count, 1), 10);
    }
    printSystemLine(`parallelScouts=${state.allowParallelScouts ? "on" : "off"} count=${state.parallelScoutCount}`);
    return true;
  }
  if (command === "scs") {
    const rawMode = String(value || "").trim().toLowerCase();
    const currentMode = normalizeScsMode(state.enableScs || "off");
    const mode = rawMode === "toggle" || !rawMode ? (currentMode === "off" ? "on" : "off") : normalizeScsMode(value);
    const knownMode =
      !rawMode ||
      [
        "on",
        "off",
        "auto",
        "smart",
        "status",
        "?",
        "toggle",
        "true",
        "false",
        "yes",
        "no",
        "y",
        "n",
        "1",
        "0",
        "enable",
        "disable",
        "enabled",
        "disabled",
      ].includes(rawMode);
    if (!knownMode) {
      printAgentMessage("Usage: /scs [on|auto|off|status]. `/scs` toggles SCS on/off for the session.");
      return true;
    }
    if (value === "status" || value === "?") {
      printAgentMessage(
        [
          `SCS mode: ${state.enableScs || "off"}`,
          "Student-Committee-Supervisor gates complex work with one main model: committee plans, student validates, supervisor executes.",
          "Use `/scs` to toggle, `/scs auto` for complex-task auto mode, `/scs on` to force it on, or `/scs off` for the normal fast pipeline.",
        ].join("\n")
      );
      return true;
    }
    state.enableScs = mode;
    if (mode === "on") {
      state.allowParallelScouts = false;
    }
    printSystemLine(`scs=${state.enableScs}${state.enableScs !== "off" ? ` main=${state.mainProvider || "localllm"}/${state.mainModel || "localllm-deep"}` : ""}`);
    if (state.enableScs === "on") {
      printAgentMessage("SCS enabled. Next run uses the main model for committee planning, student gates, and supervisor execution.");
    } else if (state.enableScs === "auto") {
      printAgentMessage("SCS auto enabled. It activates for complex, risky, or long-running tasks and stays off for simple turns.");
    } else {
      printAgentMessage("SCS disabled. Next run uses the normal routing pipeline.");
    }
    return true;
  }
  if (command === "models") {
    printModelRoles(state);
    return true;
  }
  if (command === "venice") {
    const canUseSelector = input.isTTY && output.isTTY && typeof input.setRawMode === "function";
    const action = value || (canUseSelector ? "select" : "on");
    if (action === "off" || action === "deepseek" || action === "default") {
      useDeepSeekDefaults(state);
      printSystemLine(`venice=off routing=smart route=${state.routeProvider}/${state.routeModel} main=${state.mainProvider}/${state.mainModel}`);
      return true;
    }
    if (action === "select" && canUseSelector) {
      const changed = await pickVeniceRouteAndMain(state);
      if (!changed) {
        printSystemLine(`route=${state.routeProvider || "localllm"}/${state.routeModel || "localllm-fast"} main=${state.mainProvider || "localllm"}/${state.mainModel || "localllm-deep"}`);
        return true;
      }
      const keys = providerKeyStatus(process.cwd());
      if (!keys.venice) {
        printAgentMessage("Venice model roles are selected, but no Venice key is configured. Run `/auth venice` to save one.");
      }
      return true;
    }

    const parts = action.split(/\s+/).filter(Boolean);
    const routeModel = resolveVeniceTextModel(parts[0] || "on");
    const mainModel = resolveVeniceTextModel(parts.slice(1).join(" ") || parts[0] || "on");
    if (!routeModel || !mainModel) {
      printAgentMessage(
        [
          "Usage: /venice [off|1.2|1.1|gemma] [main-model]",
          "Examples:",
          "  /venice",
          "  /venice gemma",
          "  /venice 1.2 gemma",
          "  /venice off",
        ].join("\n")
      );
      return true;
    }
    useVeniceModels(state, routeModel, mainModel);
    const keys = providerKeyStatus(process.cwd());
    printSystemLine(`venice=on routing=smart route=venice/${state.routeModel} main=venice/${state.mainModel}`);
    if (!keys.venice) {
      printAgentMessage("Venice model roles are selected, but no Venice key is configured. Run `/auth venice` to save one.");
    }
    return true;
  }
  if (command === "route") {
    if (!value) {
      if (input.isTTY && output.isTTY && typeof input.setRawMode === "function") {
        const changed = await pickModelRole("route", state);
        if (!changed) printSystemLine(`route=${state.routeProvider || "localllm"}/${state.routeModel || "localllm-fast"}`);
        return true;
      }
      printAgentMessage(
        `Route model: ${state.routeProvider || "localllm"}/${state.routeModel || "localllm-fast"}\nUse /route localllm/localllm-fast or /route fast|smart|complex.`
      );
      return true;
    }
    if (["smart", "fast", "complex", "manual"].includes(value)) {
      state.routingMode = value;
      printSystemLine(`routing=${state.routingMode}`);
      return true;
    }
    const parts = value.split(/\s+/).filter(Boolean);
    const selected = parseProviderModel(parts[0] || value, state.routeProvider || "deepseek");
    state.routeProvider = selected.provider || "localllm";
    state.routeModel = selected.model || state.routeModel || "localllm-fast";
    if (isReasoningLevel(parts[1])) state.routeReasoning = reasoningConfigValue(parts[1]);
    printSystemLine(`route=${state.routeProvider}/${state.routeModel}${formatReasoningSuffix(state.routeReasoning)}`);
    return true;
  }
  if (command === "main" || command === "model") {
    if (!value) {
      if (input.isTTY && output.isTTY && typeof input.setRawMode === "function") {
        const changed = await pickModelRole("main", state);
        if (!changed) printSystemLine(`main=${state.mainProvider || state.provider || "localllm"}/${state.mainModel || state.model || "localllm-deep"}`);
        return true;
      }
      printAgentMessage(
        `Main model: ${state.mainProvider || state.provider || "localllm"}/${state.mainModel || state.model || "localllm-deep"}\nUse /model localllm/localllm-deep or /model auto.`
      );
      return true;
    }
    if (value === "auto") {
      if (command === "main") {
        state.mainProvider = "";
        state.mainModel = "";
        state.mainReasoning = "";
        printSystemLine("main=auto");
      } else {
        state.model = "";
        printSystemLine("model=auto");
      }
      return true;
    }
    const parts = value.split(/\s+/).filter(Boolean);
    const selected = parseProviderModel(parts[0] || value, state.mainProvider || state.provider || "localllm");
    if (command === "main" || selected.provider) {
      state.mainProvider = selected.provider || "localllm";
      state.mainModel = selected.model || "localllm-deep";
      if (isReasoningLevel(parts[1])) state.mainReasoning = reasoningConfigValue(parts[1]);
      if (command === "model") {
        state.provider = state.mainProvider;
        state.model = state.mainModel;
      }
      printSystemLine(`main=${state.mainProvider}/${state.mainModel}${formatReasoningSuffix(state.mainReasoning)}`);
      return true;
    }
    state.model = value;
    printSystemLine(`model=${state.model || "auto"}`);
    return true;
  }
  if (command === "spare") {
    if (!value) {
      if (input.isTTY && output.isTTY && typeof input.setRawMode === "function") {
        const changed = await pickModelRole("spare", state);
        if (!changed) printSystemLine(`spare=${state.spareProvider}/${state.spareModel}${formatReasoningSuffix(state.spareReasoning)}`);
        return true;
      }
      printAgentMessage(`Spare model: ${state.spareProvider}/${state.spareModel}${formatReasoningSuffix(state.spareReasoning)}`);
      return true;
    }
    const parts = value.split(/\s+/).filter(Boolean);
    const selected = parseProviderModel(parts[0] || "", state.spareProvider || "localllm");
    state.spareProvider = selected.provider || "localllm";
    state.spareModel = selected.model || state.spareModel || "localllm-deep";
    if (isReasoningLevel(parts[1])) state.spareReasoning = reasoningConfigValue(parts[1]);
    printSystemLine(`spare=${state.spareProvider}/${state.spareModel}${formatReasoningSuffix(state.spareReasoning)}`);
    return true;
  }
  if (command === "wrapper") {
    if (!value) {
      printAgentMessage(
        `Wrapper: ${state.preferredWrapper || "codex"} model=${state.wrapperModel || CODEX_CLI_DEFAULT_MODEL} reasoning=${
          state.wrapperReasoning || "medium"
        } tools=${state.allowWrapperTools ? "on" : "off"}`
      );
      return true;
    }
    const parts = value.split(/\s+/).filter(Boolean);
    if (parts[0] === "on" || parts[0] === "off") {
      state.allowWrapperTools = parts[0] === "on";
      printSystemLine(`wrappers=${state.allowWrapperTools ? "on" : "off"}`);
      return true;
    }
    state.preferredWrapper = parts[0] || state.preferredWrapper || "codex";
    if (parts[1]) state.wrapperModel = parts[1];
    if (parts[2]) state.wrapperReasoning = parts[2];
    printSystemLine(`wrapper=${state.preferredWrapper} model=${state.wrapperModel} reasoning=${state.wrapperReasoning}`);
    return true;
  }
  if (command === "routing") {
    state.routingMode = value || "smart";
    printSystemLine(`routing=${state.routingMode}`);
    return true;
  }
  if (command === "provider") {
    if (!value) {
      if (input.isTTY && output.isTTY && typeof input.setRawMode === "function") {
        const changed = await pickProvider(state);
        if (!changed) printSystemLine(`provider=${state.provider || "auto"} model=${state.model || "auto"}`);
        return true;
      }
      printAgentMessage(`Provider: ${state.provider || "auto"}\nUse /provider deepseek|openai|openrouter|qwen|venice|mock.`);
      return true;
    }
    state.provider = value === "auto" ? "" : value;
    printSystemLine(`provider=${state.provider || "auto"}`);
    return true;
  }
  if (command === "installs") {
    state.packageInstallPolicy = normalizePackageInstallPolicy(value || "prompt");
    printSystemLine(`installs=${state.packageInstallPolicy}`);
    return true;
  }
  if (command === "docker") {
    if (value === "on") {
      state.sandboxMode = "docker-workspace";
      state.packageInstallPolicy = "allow";
      printSystemLine(`docker=on /workspace -> ${state.commandCwd || process.cwd()} installs=allow`);
    } else if (value === "off") {
      state.sandboxMode = "host";
      state.packageInstallPolicy = "prompt";
      printSystemLine("docker=off sandbox=host installs=prompt");
    } else if (value === "status" || value === "") {
      const config = loadConfig(
        {
          ...state,
          goal: "docker status",
          commandCwd: state.commandCwd || process.cwd(),
          sandboxMode: state.sandboxMode || "docker-workspace",
          packageInstallPolicy: state.packageInstallPolicy || "allow",
        },
        { packageDir, baseDir: state.commandCwd || process.cwd() }
      );
      const status = await getDockerSandboxStatus(config);
      printAgentMessage(formatDockerSetupText(summarizeDockerSetup({ status, packageDir })));
    } else if (value === "setup" || value === "preflight" || value === "build" || value === "latex") {
      const config = loadConfig(
        {
          ...state,
          goal: "docker setup",
          commandCwd: state.commandCwd || process.cwd(),
          sandboxMode: "docker-workspace",
          packageInstallPolicy: "allow",
        },
        { packageDir, baseDir: state.commandCwd || process.cwd() }
      );
      printSystemLine("docker=setup starting");
      const result = await runDockerPreflight(config, { buildImage: true });
      printAgentMessage(formatDockerSetupText(summarizeDockerSetup({ status: result.status, preflight: result, packageDir })));
    } else {
      printAgentMessage("Usage: /docker status OR /docker setup OR /docker on OR /docker off");
    }
    return true;
  }
  if (command === "latex") {
    if (value === "on" || value === "") {
      state.taskProfile = "latex";
      state.sandboxMode = "docker-workspace";
      state.packageInstallPolicy = "allow";
      state.maxSteps = Math.max(state.maxSteps, 30);
      printSystemLine("latex=on profile=latex sandbox=docker-workspace installs=allow maxSteps=30");
    } else if (value === "off") {
      state.taskProfile = "auto";
      printSystemLine("latex=off profile=auto");
    } else {
      printAgentMessage("Usage: /latex on OR /latex off");
    }
    return true;
  }
  if (command === "cwd") {
    state.commandCwd = value || process.cwd();
    printSystemLine(`cwd=${state.commandCwd}`);
    return true;
  }
  if (command === "init") {
    if (value === "templates" || value === "list") {
      printAgentMessage(`Available AGINTI.md templates:\n${formatInstructionTemplateList()}`);
      return true;
    }
    const template = parseInitTemplateValue(value);
    const result = await initProject(process.cwd(), { template });
    printAgentMessage(`initialized project=${result.projectRoot}\nAGINTI.md=${result.instructionsPath}\ntemplate=${result.template}`);
    return true;
  }
  const typed = `/${command}`;
  const suggestions = SLASH_COMMANDS.filter((candidate) => candidate.startsWith(typed));
  printAgentMessage(
    suggestions.length > 0
      ? `Unknown command: /${command}. Did you mean:\n${suggestions.map((item) => `  ${item}`).join("\n")}`
      : `Unknown command: /${command}. Use /help.`
  );
  return true;
}

async function runPrompt(prompt, state, packageDir, { approvalDepth = 0 } = {}) {
  const controller = new AbortController();
  const runtimePatch = interactiveRuntimePatch(state);
  const expectedRuntimeRevision = state.runtimeSnapshot ? state.runtimeRevision : undefined;
  const runMaxSteps = Math.max(
    state.maxSteps,
    recommendedMaxStepsForTask({
      goal: prompt,
      taskProfile: state.taskProfile,
    })
  );
  const config = loadConfig(
    {
      ...interactiveRuntimeArgs(state),
      provider: state.provider,
      model: state.model,
      routingMode: state.routingMode,
      commandCwd: state.commandCwd,
      permissionMode: state.permissionMode,
      sandboxMode: state.sandboxMode,
      packageInstallPolicy: state.packageInstallPolicy,
      workspaceWritePolicy: state.workspaceWritePolicy,
      allowShellTool: state.allowShellTool,
      allowFileTools: state.allowFileTools,
      allowAuxiliaryTools: state.allowAuxiliaryTools,
      allowHostedImagePerception: state.allowHostedImagePerception,
      allowHostedWebResearch: state.allowHostedWebResearch,
      allowHostedJsonSpecialist: state.allowHostedJsonSpecialist,
      allowHostedWritingSpecialist: state.allowHostedWritingSpecialist,
      allowWebSearch: state.allowWebSearch,
      allowMcpTools: state.allowMcpTools,
      allowParallelScouts: state.allowParallelScouts,
      enableScs: state.enableScs,
      parallelScoutCount: state.parallelScoutCount,
      allowWrapperTools: state.allowWrapperTools,
      allowDestructive: state.allowDestructive,
      allowPasswords: state.allowPasswords,
      allowOutsideWorkspaceFileTools: state.allowOutsideWorkspaceFileTools,
      preferredWrapper: state.preferredWrapper,
      routeProvider: state.routeProvider,
      routeModel: state.routeModel,
      routeReasoning: state.routeReasoning,
      mainProvider: state.mainProvider,
      mainModel: state.mainModel,
      mainReasoning: state.mainReasoning,
      spareProvider: state.spareProvider,
      spareModel: state.spareModel,
      spareReasoning: state.spareReasoning,
      wrapperModel: state.wrapperModel,
      wrapperReasoning: state.wrapperReasoning,
      auxiliaryProvider: state.auxiliaryProvider,
      auxiliaryModel: state.auxiliaryModel,
      taskProfile: state.taskProfile,
      language: state.language || cliLanguage,
      maxSteps: runMaxSteps,
      dynamicSteps: state.dynamicSteps,
      dynamicStepExtensionLimit: state.dynamicStepExtensionLimit,
      dynamicStepHardCap: state.dynamicStepHardCap,
      dynamicStepExtensionSize: state.dynamicStepExtensionSize,
      headless: state.headless,
      resume: state.sessionId,
      goal: prompt,
    },
    { packageDir, baseDir: process.cwd() }
  );
  if (expectedRuntimeRevision !== undefined) {
    config.expectedRuntimeRevision = expectedRuntimeRevision;
    if (runtimePatch) config.runtimePatch = runtimePatch;
  }

  state.sessionId = config.resume || config.sessionId || state.sessionId;
  state.status = "running";
  state.activeGoal = compactLine(prompt, 84);
  state.lastEvent = "";

  const store = new SessionStore(config.sessionsDir, state.sessionId, {
    projectRoot: config.baseDir,
    commandCwd: config.commandCwd,
    projectSessionsDir: config.projectSessionsDir,
  });
  const liveInput = new LiveRunInput({ state, store, controller });
  activeRunController = controller;
  activeRunExitAfterStop = false;
  activeRunAbortSource = "";
  clearRunForceExit();
  const liveStarted = liveInput.start();
  const detachInterrupts = liveStarted ? () => {} : attachRunInterrupts(controller);
  if (liveStarted) {
    liveInput.setStatus(`running · ${state.activeGoal}`);
  } else {
    printSystemLine(`session=${state.sessionId}`);
    printSystemLine(`status=running workingOn=${state.activeGoal}`);
  }
  let result;
  let runError = null;
  let queuedAfterFinish = [];
  let latestPermissionAdvice = null;
  try {
    result = await runAgent({
      ...config,
      abortSignal: controller.signal,
      onConsole: (text, options = {}) => {
        if (options.kind === "assistant") {
          printAgentMessage(text);
        } else if (options.kind === "plan") {
          printWrapped(`${label("plan", ansi.systemBg)} `, text);
        } else if (options.kind === "heading") {
          printHeading(text);
        } else if (options.error) {
          outputLine(`${label("error", ansi.systemBg)} ${stripMarkdown(text)}`);
        } else if (options.kind === "meta" && liveStarted) {
          const trimmed = String(text || "").trim();
          if (trimmed) liveInput.setStatus(trimmed);
        } else {
          printSystemLine(text);
        }
      },
      onLog: (message, data = {}) => {
        if (message === "command.output") printCommandOutputLog(data);
      },
      onEvent: (type, data = {}) => {
        if (type === "plan.created") {
          printStatusEvent(state, "planned");
        } else if (type === "budget.initialized") {
          state.currentMaxSteps = data.currentMaxSteps || data.initialMaxSteps || state.maxSteps;
          printStatusEvent(state, "budget", `${state.currentMaxSteps} steps`);
        } else if (type === "conversation.continued") {
          printStatusEvent(state, "continued", compactLine(data.prompt || "", 64));
        } else if (type === "surgical_context.prepared") {
          printStatusEvent(state, "context", data.fingerprint || "prepared");
        } else if (type === "surgical_context.failed") {
          printStatusEvent(state, "context_failed", data.error || "");
        } else if (type === "scs.plan.requested") {
          printStatusEvent(state, "scs_plan", `${data.provider || "model"}/${data.model || ""}`);
        } else if (type === "model.requested") {
          printStatusEvent(state, "model_wait", `${data.provider || "model"}/${data.model || ""}`, {
            step: data.step,
            maxSteps: state.currentMaxSteps,
          });
        } else if (type === "tool.started") {
          printStatusEvent(state, "tool", toolStatusDetails(data));
        } else if (type === "tool.completed" || type === "tool.failed") {
          if (data.toolName === "finish" && printEmbeddedWorkspaceResult(data.result || data.args?.result || "", { labelName: "finish" })) {
            // The finish tool can recap a workspace diff; render it like the original write/patch event.
          } else {
            printStatusEvent(state, type === "tool.failed" || data.ok === false ? "tool_failed" : "tool_done", toolStatusDetails(data));
          }
        } else if (type === "file.changed") {
          printWorkspaceChange(data);
        } else if (type === "tool.blocked") {
          printStatusEvent(state, "tool_blocked", data.toolName || data.reason || "unknown");
          if (data.permissionAdvice) {
            const advice = data.permissionAdvice;
            latestPermissionAdvice = {
              ...advice,
              category: advice.category || data.category || "",
            };
            outputLine(`${label("perm", ansi.red)} ${compactLine(advice.summary || advice.reason || "Permission advice available.", 104)}`);
            if (advice.suggestedCommand) outputLine(`${color(" | ", ansi.red)} rerun: ${compactLine(advice.suggestedCommand, 120)}`);
            if (advice.trustedHostCommand) outputLine(`${color(" | ", ansi.red)} host: ${compactLine(advice.trustedHostCommand, 120)}`);
          }
        } else if (type === "loop.guard") {
          printStatusEvent(state, "loop_guard", data.toolName || "");
        } else if (type === "conversation.queued_input_applied") {
          liveInput.markApplied(data);
          printStatusEvent(state, "queued_input_applied", data.priority === "asap" ? "asap" : "");
        } else if (type === "session.finished") {
          printStatusEvent(state, "finished");
        } else if (type === "session.stopped") {
          printStatusEvent(state, "stopped", data.reason || "");
        } else if (type === "model.responded") {
          printStatusEvent(state, "model_responded", data.content ? data.content.slice(0, 80).replace(/\s+/g, " ") : "", {
            step: data.step,
            maxSteps: state.currentMaxSteps,
          });
        }
      },
    });
  } catch (error) {
    runError = error;
  } finally {
    detachInterrupts();
    queuedAfterFinish = await liveInput.stop();
    clearRunForceExit();
  }
  if (runError) {
    // runAgent durably accepts a continuation and any CAS runtime patch before
    // provider readiness. Refresh even on failure so the next interactive turn
    // uses the persisted revision instead of getting stuck on a stale CAS.
    try {
      await hydrateInteractiveSessionRuntime(state, state.sessionId);
    } catch (refreshError) {
      printSystemLine(
        `runtime refresh failed; use /resume ${state.sessionId}: ${compactLine(refreshError?.message || refreshError, 96)}`
      );
    }
    state.status = isAbortError(runError) ? "stopped" : "failed";
    state.activeGoal = "";
    printSystemLine(`status=${state.status} session=${state.sessionId}`);
    const exitSession = Boolean(runError.exitSession || activeRunExitAfterStop);
    clearActiveRunControl(controller);
    if (isAbortError(runError) && !exitSession) return queuedAfterFinish;
    throw runError;
  }
  state.sessionId = result.sessionId || state.sessionId;
  try {
    await hydrateInteractiveSessionRuntime(state, state.sessionId);
  } catch (error) {
    clearActiveRunControl(controller);
    throw error;
  }
  state.status = result.stopped ? "stopped" : "idle";
  state.activeGoal = "";
  printSystemLine(`status=${state.status} session=${state.sessionId}`);
  if (result.stopped && result.reason === "user_interrupt") {
    const exitSession = activeRunExitAfterStop;
    const abortSource = activeRunAbortSource || "ctrl-c";
    clearActiveRunControl(controller);
    if (exitSession) {
      throw createAbortError("Session stopped by ctrl-c.", { source: abortSource, exitSession: true });
    }
    printAgentMessage("Active run stopped. Session saved; enter a new prompt or use /status.");
    return [];
  }
  clearActiveRunControl(controller);
  if (!result.stopped && latestPermissionAdvice) {
    const approvalQueued = await maybeContinueAfterPermissionApproval(latestPermissionAdvice, state, packageDir, {
      approvalDepth,
      originalGoal: prompt,
    });
    return [...queuedAfterFinish, ...approvalQueued];
  }
  return queuedAfterFinish;
}

export async function startInteractiveCli(args = {}, { packageDir, packageVersion, webAppUrl = "", webAppNotice = "" } = {}) {
  const state = createState({ ...args, webAppUrl, webAppNotice });
  if (state.sessionId) {
    await hydrateInteractiveSessionRuntime(state, state.sessionId, {
      runtimePatch: state.initialRuntimePatch,
      expectedRuntimeRevision: state.initialExpectedRuntimeRevision,
    });
  }
  delete state.initialRuntimePatch;
  delete state.initialExpectedRuntimeRevision;
  const detachProcessInterrupts = installProcessInterruptHandlers();
  setCliLanguage(state.language);
  const rl =
    input.isTTY && output.isTTY
      ? null
      : readline.createInterface({
          input,
          output,
          terminal: false,
          completer: commandCompleter,
        });
  // Begin iteration before any asynchronous startup/history work. A one-shot
  // question listener otherwise drops pipe lines (and EOF) arriving before the
  // first question or while the preceding prompt is still being processed.
  const inputLines = rl?.[Symbol.asyncIterator]();

  try {
    await renderLaunchHeader(packageVersion, state.language, state.webAppUrl, state.webAppNotice);
    printSystemLine(`${tr("project")}: ${process.cwd()}`);
    await maybeOnboardDeepSeekKey(state);
    printAgentMessage(tr("interactiveIntro"));
    printStatus(state);
    await printResumeHistory(state);

    while (true) {
      let answer = "";
      try {
        answer = await readPromptAnswer(rl, state, inputLines);
      } catch (error) {
        if (error?.code === "ERR_USE_AFTER_CLOSE") break;
        if (isAbortError(error)) {
          if (error.exitSession) process.exitCode = 130;
          await printResumeHint(state);
          break;
        }
        throw error;
      }
      const line = canonicalSlashPromptBuffer(answer).trim();
      if (!line) continue;
      if (line.startsWith("/")) {
        const keepGoing = await handleCommand(line, state, packageDir);
        if (!keepGoing) break;
        continue;
      }

      try {
        const pendingPrompts = [{ content: line }];
        while (pendingPrompts.length > 0) {
          const nextPrompt = pendingPrompts.shift();
          const content = canonicalSlashPromptBuffer(String(nextPrompt.content || "")).trim();
          if (!content) continue;
          if (content.startsWith("/")) {
            const keepGoing = await handleCommand(content, state, packageDir);
            if (!keepGoing) return;
            continue;
          }
          const queued = await runPrompt(content, state, packageDir);
          pendingPrompts.push(...queued.filter((item) => String(item.content || "").trim()));
        }
      } catch (error) {
        if (isAbortError(error)) {
          if (error.exitSession) process.exitCode = 130;
          await printResumeHint(state);
          break;
        }
        console.error(`${label("error", ansi.systemBg)} ${error.message}`);
      }
    }
  } finally {
    detachProcessInterrupts();
    rl?.close();
    await inputLines?.return();
    restoreTerminalForExit();
  }
}
