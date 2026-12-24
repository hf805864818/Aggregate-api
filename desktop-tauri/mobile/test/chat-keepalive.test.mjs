import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = name => readFileSync(resolve(root, name), 'utf8')

test('A2A-CHAT-PAGE-KEEPALIVE-FIX keeps ChatView mounted while switching tabs', () => {
  const app = read('src/App.tsx')
  assert.match(app, /A2A-CHAT-PAGE-KEEPALIVE-FIX/)
  assert.match(app, /chatMounted \? \(/)
  assert.match(app, /display: tab === 'chat' \? 'block' : 'none', width: '100%', height: '100%', minHeight: 0/)
  assert.doesNotMatch(app, /\{tab === 'chat' \? <ChatView \/> : null\}/)
})

test('A2A-CHAT-KEEPALIVE-SAVE-FIX persists user message and streams partial saves', () => {
  const chat = read('src/views/ChatView.tsx')
  assert.match(chat, /A2A-CHAT-KEEPALIVE-SAVE-FIX/)
  assert.match(chat, /setMessages\(nextHistory\)\s*\n\s*void saveAssistantSession\(/)
  assert.match(chat, /savePartial\(accContent, accReasoning\)/)
  assert.match(chat, /if \(partialSaving\) await partialSaving/)
})
