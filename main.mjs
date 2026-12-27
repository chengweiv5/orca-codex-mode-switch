import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cycleMode, getModeStatus, setMode } from './lib/mode.mjs'
import { syncOrcaDefaultModel } from './lib/orca-sync.mjs'

const STATUS_ITEMS = [
  { id: 'mode-chatgpt', mode: 'chatgpt', text: '本机 Codex · ChatGPT Plus', icon: 'bot' },
  { id: 'mode-ark', mode: 'ark', text: '本机 Codex · Ark Agent Plan', icon: 'plug' },
  { id: 'mode-fakemodel', mode: 'fakemodel', text: '本机 Codex · Fakemodel', icon: 'star' },
]

const ORCA_CLI =
  process.env.ORCA_CLI_COMMAND ||
  '/Applications/Orca.app/Contents/Resources/bin/orca'

async function updateStatusBar(orca) {
  const status = getModeStatus()
  for (const item of STATUS_ITEMS) {
    const active = status.mode === item.mode
    await orca.host.call('statusBar.update', {
      id: item.id,
      text: item.text,
      icon: item.icon,
      tone: active ? 'success' : 'neutral',
      tooltip: active
        ? `当前：${item.text}。仅本机 Codex 新会话生效，不影响 devbox Pi。`
        : `点击切到 ${item.text}。仅本机 Codex 新会话生效，不影响 devbox Pi。`,
      visible: true,
    })
  }
  return status
}

function refreshOrcaModelCatalog(orca, timeoutMs = 5000) {
  if (!existsSync(ORCA_CLI)) {
    orca.log(`Model catalog refresh skipped: ${ORCA_CLI} not found`)
    return Promise.resolve(false)
  }
  return new Promise((resolve) => {
    let settled = false
    let timer = null
    let child = null
    const finish = (ok) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      child?.unref()
      resolve(ok)
    }

    try {
      child = spawn(
        ORCA_CLI,
        ['agent', 'models', '--environment', 'local', '--agent', 'codex', '--json'],
        { stdio: 'ignore', detached: true },
      )
    } catch (error) {
      orca.log(`Model catalog refresh failed: ${String(error)}`)
      resolve(false)
      return
    }

    timer = setTimeout(() => {
      orca.log('Model catalog refresh timed out; continuing in background')
      finish(false)
    }, timeoutMs)
    timer.unref?.()
    child.once('error', (error) => {
      orca.log(`Model catalog refresh failed: ${error.message}`)
      finish(false)
    })
    child.once('exit', (code) => {
      if (code !== 0) {
        orca.log(`Model catalog refresh exited with code ${code}`)
      }
      finish(code === 0)
    })
  })
}

function switchResultMessage(result, sync) {
  const suffix = result.changed
    ? `已切到 ${result.label}`
    : `当前已是 ${result.label}`
  const effortSuffix = result.effort
    ? `（思考强度 ${result.effort}）`
    : ''
  if (sync.defaultModelError) {
    return `${suffix}，但 Orca 默认模型同步失败：${sync.defaultModelError}。可再点一次当前按钮重试。`
  }
  if (!sync.catalogRefreshed) {
    return `${suffix}，默认模型已设为 ${result.model}${effortSuffix}，但模型列表刷新失败；可再点一次当前按钮重试。`
  }
  return `${suffix}，默认模型已设为 ${result.model}${effortSuffix}。仅本机 Codex 新会话生效，不影响 devbox Pi。`
}

async function finishSwitch(orca, result) {
  await updateStatusBar(orca)
  const catalogRefreshed = await refreshOrcaModelCatalog(orca)
  let defaultModelError = null
  try {
    await syncOrcaDefaultModel(result.model, {
      effort: result.effort || undefined,
    })
    orca.log(
      `Synced Orca default model to ${result.model}${result.effort ? ` (${result.effort})` : ''}`,
    )
  } catch (error) {
    defaultModelError = error instanceof Error ? error.message : String(error)
    orca.log(`Orca default model sync failed: ${defaultModelError}`)
  }
  return switchResultMessage(result, { defaultModelError, catalogRefreshed })
}

export default function activate(orca) {
  void updateStatusBar(orca).catch((error) => {
    orca.log(`Status bar initialization failed: ${String(error)}`)
  })

  const directCommands = {
    useChatgpt: 'chatgpt',
    useArk: 'ark',
    useFakemodel: 'fakemodel',
  }

  for (const [commandId, mode] of Object.entries(directCommands)) {
    orca.commands.register(commandId, async () => {
      const result = setMode(mode)
      return await finishSwitch(orca, result)
    })
  }

  orca.commands.register('cycle', async () => {
    const result = cycleMode()
    return await finishSwitch(orca, result)
  })
}
