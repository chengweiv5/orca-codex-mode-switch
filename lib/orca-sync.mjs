import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const DEFAULT_SESSION_ID = 'codex-mode-switch'
const DEFAULT_TIMEOUT_MS = 5000

export function resolveOrcaUserDataPath(overrides = {}) {
  if (overrides.orcaUserDataPath) {
    return path.resolve(overrides.orcaUserDataPath)
  }
  if (process.env.ORCA_USER_DATA_PATH) {
    return path.resolve(process.env.ORCA_USER_DATA_PATH)
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'orca')
  }
  if (process.platform === 'win32') {
    return path.join(
      process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      'orca',
    )
  }
  return path.join(
    process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
    'orca',
  )
}

export function resolveOrcaRuntimeMetadataPath(overrides = {}) {
  return path.join(resolveOrcaUserDataPath(overrides), 'orca-runtime.json')
}

function findLocalTransport(metadata) {
  const transports = Array.isArray(metadata?.transports)
    ? metadata.transports
    : []
  return transports.find(
    (transport) =>
      transport &&
      (transport.kind === 'unix' || transport.kind === 'named-pipe') &&
      typeof transport.endpoint === 'string' &&
      transport.endpoint.length > 0,
  )
}

export async function callOrcaRuntime(method, params, overrides = {}) {
  const metadataPath =
    overrides.metadataPath || resolveOrcaRuntimeMetadataPath(overrides)
  let metadata
  try {
    metadata =
      overrides.metadata || JSON.parse(fs.readFileSync(metadataPath, 'utf8'))
  } catch (error) {
    throw new Error(
      `无法读取 Orca runtime 信息：${metadataPath}（${error.message}）`,
    )
  }
  if (!metadata?.authToken) {
    throw new Error('Orca runtime 信息缺少 authToken')
  }
  const transport = findLocalTransport(metadata)
  if (!transport) {
    throw new Error('Orca runtime 没有可用的本地 socket')
  }

  const timeoutMs = overrides.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const requestId = crypto.randomUUID()
  const request = `${JSON.stringify({
    id: requestId,
    authToken: metadata.authToken,
    method,
    params,
  })}\n`

  return await new Promise((resolve, reject) => {
    let settled = false
    let buffer = ''
    let timer = null
    let socket = null

    const finish = (error, response) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      try {
        socket?.destroy()
      } catch {
        // Keep the original result or error.
      }
      if (error) reject(error)
      else resolve(response)
    }

    try {
      socket = net.createConnection(transport.endpoint)
    } catch (error) {
      finish(
        new Error(`无法连接 Orca runtime：${error.message}`),
      )
      return
    }

    timer = setTimeout(() => {
      finish(new Error(`Orca runtime 请求超时：${method}`))
    }, timeoutMs)
    timer.unref?.()

    socket.setEncoding('utf8')
    socket.once('error', (error) => {
      finish(new Error(`无法连接 Orca runtime：${error.message}`))
    })
    socket.once('close', () => {
      if (!settled) finish(new Error('Orca runtime 在响应前关闭了连接'))
    })
    socket.on('data', (chunk) => {
      buffer += chunk
      while (!settled) {
        const newline = buffer.indexOf('\n')
        if (newline === -1) return
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (!line) continue

        let response
        try {
          response = JSON.parse(line)
        } catch (error) {
          finish(
            new Error(`Orca runtime 返回了无效 JSON：${error.message}`),
          )
          return
        }
        if (response.id !== requestId) {
          continue
        }
        if (
          response._meta?.runtimeId &&
          metadata.runtimeId &&
          response._meta.runtimeId !== metadata.runtimeId
        ) {
          finish(new Error('Orca runtime 在请求期间发生了变化'))
          return
        }
        if (response.ok === false) {
          const code = response.error?.code
            ? `${response.error.code}: `
            : ''
          const message = response.error?.message || '未知错误'
          finish(new Error(`${code}${message}`))
          return
        }
        finish(null, response.result)
        return
      }
    })
    socket.once('connect', () => {
      try {
        socket.write(request)
      } catch (error) {
        finish(new Error(`无法向 Orca runtime 发送请求：${error.message}`))
      }
    })
  })
}

export async function syncOrcaDefaultModel(model, overrides = {}) {
  if (typeof model !== 'string' || !model.trim()) {
    throw new Error('默认模型不能为空')
  }
  const normalizedModel = model.trim()
  const effort =
    typeof overrides.effort === 'string' ? overrides.effort.trim() : ''
  const picks = [
    {
      modelId: normalizedModel,
      optionId: 'model',
      value: normalizedModel,
      adoptModelAsLaunchDefault: true,
    },
  ]
  if (effort) {
    picks.push({
      modelId: normalizedModel,
      optionId: 'effort',
      value: effort,
      adoptModelAsLaunchDefault: false,
    })
  }
  const result = await callOrcaRuntime(
    'settings.mutateNativeChatSessionOptions',
    {
      type: 'apply-picks',
      agent: 'codex',
      sessionId: overrides.sessionId || DEFAULT_SESSION_ID,
      picks,
    },
    overrides,
  )
  if (result?.ok !== true) {
    throw new Error('Orca 未确认默认模型已更新')
  }
  return { model: normalizedModel, ...(effort ? { effort } : {}) }
}
