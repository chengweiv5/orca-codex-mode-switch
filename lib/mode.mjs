import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const MODE_KEYS = ['model', 'model_provider', 'model_catalog_json']
const TOP_LEVEL_MODE_LINE = /^\s*(model|model_provider|model_catalog_json)\s*=/
const TOP_LEVEL_MODE_VALUE = /^\s*(model|model_provider|model_catalog_json)\s*=\s*(.*)$/

export const MODE_ORDER = ['chatgpt', 'ark', 'fakemodel']

export const MODES = Object.freeze({
  chatgpt: {
    label: 'ChatGPT Plus',
    icon: 'bot',
    tone: 'success',
    effort: 'medium',
  },
  ark: {
    label: 'Ark Agent Plan',
    icon: 'plug',
    tone: 'accent',
    effort: 'max',
  },
  fakemodel: {
    label: 'Fakemodel',
    icon: 'star',
    tone: 'warning',
    effort: 'xhigh',
  },
})

const FAKEMODEL_SLUGS = new Set([
  'gpt-high',
  'gpt-light',
  'gpt-standard',
  'deepseek-flash',
  'bytedance-ark/ark-modelhub/gpt-6-astra',
])

export function resolvePaths(overrides = {}) {
  const codexHome = path.resolve(
    overrides.codexHome ||
      process.env.ORCA_CODEX_MODE_HOME ||
      path.join(os.homedir(), '.codex'),
  )
  return {
    codexHome,
    configPath: path.join(codexHome, 'config.toml'),
    statePath: path.join(codexHome, 'orca-codex-mode.json'),
    backupDir: path.join(codexHome, 'orca-codex-mode-backups'),
    arkCatalogPath: path.join(codexHome, 'config.models.ark-agent-plan.json'),
    fakemodelCatalogPath: path.join(codexHome, 'config.models.fakemodel.json'),
    legacyCatalogPath: path.join(codexHome, 'config.models.merged.json'),
  }
}

function parseTomlScalar(raw) {
  const value = raw.trim()
  if (value.startsWith('"')) {
    const match = value.match(/^"(?:\\.|[^"\\])*"/)
    if (match) {
      try {
        return JSON.parse(match[0])
      } catch {
        return match[0].slice(1, -1)
      }
    }
  }
  if (value.startsWith("'")) {
    const end = value.indexOf("'", 1)
    if (end > 0) return value.slice(1, end)
  }
  return value.replace(/\s+#.*$/, '').trim()
}

export function readTopLevelModeValues(text) {
  const values = {
    model: null,
    model_provider: null,
    model_catalog_json: null,
  }
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) break
    const match = line.match(TOP_LEVEL_MODE_VALUE)
    if (match) values[match[1]] = parseTomlScalar(match[2])
  }
  return values
}

function quoteToml(value) {
  return JSON.stringify(String(value))
}

export function replaceTopLevelModeValues(text, values) {
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const firstTable = lines.findIndex((line) => /^\s*\[/.test(line))
  const splitAt = firstTable === -1 ? lines.length : firstTable
  const top = lines
    .slice(0, splitAt)
    .filter((line) => !TOP_LEVEL_MODE_LINE.test(line))
  const rest = lines.slice(splitAt)

  let insertAt = 0
  while (insertAt < top.length) {
    const line = top[insertAt].trim()
    if (line !== '' && !line.startsWith('#')) break
    insertAt += 1
  }

  const modeLines = []
  if (values.model) modeLines.push(`model = ${quoteToml(values.model)}`)
  if (values.model_provider) {
    modeLines.push(`model_provider = ${quoteToml(values.model_provider)}`)
  }
  if (values.model_catalog_json) {
    modeLines.push(
      `model_catalog_json = ${quoteToml(values.model_catalog_json)}`,
    )
  }
  top.splice(insertAt, 0, ...modeLines)

  const joined = rest.length
    ? `${top.join('\n')}\n${rest.join('\n')}`
    : top.join('\n')
  const normalized = joined.endsWith('\n') ? joined : `${joined}\n`
  return newline === '\n' ? normalized : normalized.replace(/\n/g, newline)
}

function modeFromConfig(values) {
  const provider = values.model_provider
  if (provider === 'openai') return 'chatgpt'
  if (provider === 'arkcli-agent-plan') return 'ark'
  if (provider === 'fakemodel') return 'fakemodel'

  const catalog = values.model_catalog_json || ''
  if (catalog.includes('fakemodel')) return 'fakemodel'
  if (catalog.includes('ark-agent-plan')) return 'ark'
  if (FAKEMODEL_SLUGS.has(values.model)) return 'fakemodel'

  // Legacy custom provider was the hybrid gateway. Current Ark models are
  // the safe default when the model cannot be identified as Fakemodel.
  return 'ark'
}

function defaultValuesFor(mode, paths, currentValues = {}) {
  if (mode === 'chatgpt') {
    return {
      model: 'gpt-6.3-astra',
      model_provider: 'openai',
      model_catalog_json: null,
      effort: MODES.chatgpt.effort,
    }
  }
  if (mode === 'fakemodel') {
    return {
      model: FAKEMODEL_SLUGS.has(currentValues.model)
        ? currentValues.model
        : 'gpt-high',
      model_provider: 'fakemodel',
      model_catalog_json: paths.fakemodelCatalogPath,
      effort: MODES.fakemodel.effort,
    }
  }
  return {
    model: 'deepseek-v4.1-flash-1214',
    model_provider: 'arkcli-agent-plan',
    model_catalog_json: paths.arkCatalogPath,
    effort: MODES.ark.effort,
  }
}

function loadState(paths) {
  try {
    const parsed = JSON.parse(fs.readFileSync(paths.statePath, 'utf8'))
    if (parsed && parsed.modes && typeof parsed.modes === 'object') {
      return parsed
    }
  } catch {
    // The state file is optional; the config remains the source of truth.
  }
  return null
}

function normalizeValues(values, fallback = {}) {
  return {
    model: values?.model ?? fallback.model ?? null,
    model_provider:
      values?.model_provider ?? fallback.model_provider ?? null,
    model_catalog_json:
      values?.model_catalog_json ?? fallback.model_catalog_json ?? null,
    effort: values?.effort ?? fallback.effort ?? null,
  }
}

function buildState(currentMode, currentValues, paths) {
  const explicitArk = currentValues.model_provider === 'arkcli-agent-plan'
  const explicitFakemodel = currentValues.model_provider === 'fakemodel'
  return {
    version: 2,
    active: currentMode,
    modes: {
      chatgpt:
        currentMode === 'chatgpt'
          ? {
              ...currentValues,
              model_provider: 'openai',
              model_catalog_json: null,
              effort: MODES.chatgpt.effort,
            }
          : defaultValuesFor('chatgpt', paths, currentValues),
      ark:
        explicitArk
          ? {
              ...currentValues,
              model_provider: 'arkcli-agent-plan',
              model_catalog_json: paths.arkCatalogPath,
              effort: MODES.ark.effort,
            }
          : defaultValuesFor('ark', paths, currentValues),
      fakemodel:
        explicitFakemodel
          ? {
              ...currentValues,
              model_provider: 'fakemodel',
              model_catalog_json: paths.fakemodelCatalogPath,
              effort: MODES.fakemodel.effort,
            }
          : defaultValuesFor('fakemodel', paths, currentValues),
    },
    updatedAt: new Date().toISOString(),
  }
}

function ensureState(currentMode, currentValues, paths) {
  const existing = loadState(paths)
  if (!existing || existing.version !== 2) {
    const built = buildState(currentMode, currentValues, paths)
    if (existing?.version === 1 && existing.modes?.chatgpt) {
      built.modes.chatgpt = normalizeValues(
        existing.modes.chatgpt,
        built.modes.chatgpt,
      )
    }
    return built
  }

  existing.version = 2
  existing.active = currentMode
  existing.modes ||= {}
  for (const mode of MODE_ORDER) {
    existing.modes[mode] = normalizeValues(
      existing.modes[mode],
      defaultValuesFor(mode, paths, currentValues),
    )
  }
  return existing
}

function atomicWrite(filePath, contents, mode = 0o600) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const tempPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`,
  )
  fs.writeFileSync(tempPath, contents, { mode })
  try {
    fs.renameSync(tempPath, filePath)
  } catch (error) {
    try {
      fs.unlinkSync(tempPath)
    } catch {
      // Keep the original write error.
    }
    throw error
  }
}

function backupConfig(paths, fromMode) {
  fs.mkdirSync(paths.backupDir, { recursive: true, mode: 0o700 })
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '')
  const backupPath = path.join(
    paths.backupDir,
    `config.toml.${fromMode}.${stamp}.${process.pid}.bak`,
  )
  fs.copyFileSync(paths.configPath, backupPath, fs.constants.COPYFILE_EXCL)
  try {
    const backups = fs
      .readdirSync(paths.backupDir)
      .filter((name) => /^config\.toml\..+\.bak$/.test(name))
      .map((name) => {
        const fullPath = path.join(paths.backupDir, name)
        return { fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs }
      })
      .sort((left, right) => right.mtimeMs - left.mtimeMs)
    for (const stale of backups.slice(20)) {
      fs.unlinkSync(stale.fullPath)
    }
  } catch {
    // Backup pruning is best-effort and must not block the switch.
  }
  return backupPath
}

function targetValuesFor(mode, state, paths, currentValues) {
  const target = normalizeValues(
    state.modes[mode],
    defaultValuesFor(mode, paths, currentValues),
  )
  if (mode === 'chatgpt') {
    target.model = target.model || 'gpt-6.3-astra'
    target.model_provider = 'openai'
    target.model_catalog_json = null
  } else if (mode === 'fakemodel') {
    target.model = target.model || 'gpt-high'
    target.model_provider = 'fakemodel'
    target.model_catalog_json = paths.fakemodelCatalogPath
  } else {
    target.model = target.model || 'deepseek-v4.1-flash-1214'
    target.model_provider = 'arkcli-agent-plan'
    target.model_catalog_json = paths.arkCatalogPath
  }
  return target
}

function valuesEqual(left, right) {
  return MODE_KEYS.every((key) => (left[key] ?? null) === (right[key] ?? null))
}

export function getModeStatus(overrides = {}) {
  const paths = resolvePaths(overrides)
  const text = fs.readFileSync(paths.configPath, 'utf8')
  const currentValues = readTopLevelModeValues(text)
  const mode = modeFromConfig(currentValues)
  return {
    mode,
    ...MODES[mode],
    values: currentValues,
    paths,
  }
}

export function setMode(mode, overrides = {}) {
  if (!Object.hasOwn(MODES, mode)) {
    throw new Error(`Unknown mode: ${mode}`)
  }
  const paths = resolvePaths(overrides)
  const text = fs.readFileSync(paths.configPath, 'utf8')
  const currentValues = readTopLevelModeValues(text)
  const currentMode = modeFromConfig(currentValues)
  const state = ensureState(currentMode, currentValues, paths)

  const explicitProvider = [
    'openai',
    'arkcli-agent-plan',
    'fakemodel',
  ].includes(currentValues.model_provider)
  if (explicitProvider) {
    state.modes[currentMode] = normalizeValues(
      currentValues,
      state.modes[currentMode],
    )
  }

  const targetValues = targetValuesFor(mode, state, paths, currentValues)
  if (valuesEqual(currentValues, targetValues)) {
    state.active = mode
    state.updatedAt = new Date().toISOString()
    atomicWrite(paths.statePath, `${JSON.stringify(state, null, 2)}\n`)
    return {
      changed: false,
      mode,
      previousMode: currentMode,
      previousModel: currentValues.model,
      label: MODES[mode].label,
      model: targetValues.model,
      modelProvider: targetValues.model_provider,
      catalogPath: targetValues.model_catalog_json,
      effort: targetValues.effort,
      configPath: paths.configPath,
    }
  }

  const nextText = replaceTopLevelModeValues(text, targetValues)
  const verified = readTopLevelModeValues(nextText)
  for (const key of MODE_KEYS) {
    const expected = targetValues[key] ?? null
    const actual = verified[key] ?? null
    if (expected !== actual) {
      throw new Error(`Mode switch verification failed for ${key}`)
    }
  }

  const backupPath = backupConfig(paths, currentMode)
  atomicWrite(paths.configPath, nextText)
  state.active = mode
  state.updatedAt = new Date().toISOString()
  atomicWrite(paths.statePath, `${JSON.stringify(state, null, 2)}\n`)

  return {
    changed: true,
    mode,
    previousMode: currentMode,
    previousModel: currentValues.model,
    label: MODES[mode].label,
    model: targetValues.model,
    modelProvider: targetValues.model_provider,
    catalogPath: targetValues.model_catalog_json,
    effort: targetValues.effort,
    configPath: paths.configPath,
    backupPath,
  }
}

export function cycleMode(overrides = {}) {
  const current = getModeStatus(overrides)
  const next =
    MODE_ORDER[(MODE_ORDER.indexOf(current.mode) + 1) % MODE_ORDER.length]
  return setMode(next, overrides)
}
