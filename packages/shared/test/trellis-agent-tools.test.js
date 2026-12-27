import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TRELLIS_AGENT_SKILL_TARGETS,
  TRELLIS_AGENT_TOOLS,
  TRELLIS_SUPPORTED_AGENT_TOOL_IDS,
  TRELLIS_VISIBLE_AGENT_TOOLS,
  detectTrellisAgentTools,
  getTrellisAgentTool,
  normalizeTrellisAgentTools,
} from '../trellis-agent-tools.js'

test('Trellis Agent 工具目录的 ID、flag、显示名和探测目录唯一', () => {
  assert.equal(TRELLIS_AGENT_TOOLS.length, 22)
  assert.equal(new Set(TRELLIS_AGENT_TOOLS.map((tool) => tool.id)).size, TRELLIS_AGENT_TOOLS.length)
  assert.equal(
    new Set(TRELLIS_AGENT_TOOLS.map((tool) => tool.flag)).size,
    TRELLIS_AGENT_TOOLS.length,
  )
  assert.equal(
    new Set(TRELLIS_AGENT_TOOLS.map((tool) => tool.label)).size,
    TRELLIS_AGENT_TOOLS.length,
  )
  const presencePaths = TRELLIS_AGENT_TOOLS.flatMap((tool) => tool.presencePaths)
  assert.equal(new Set(presencePaths).size, presencePaths.length)
  for (const tool of TRELLIS_AGENT_TOOLS) {
    assert.match(tool.flag, /^--[a-z][a-z-]*$/)
    assert.ok(tool.presencePaths.length > 0)
    assert.equal(new Set(tool.presencePaths).size, tool.presencePaths.length)
    for (const presencePath of tool.presencePaths) {
      assert.doesNotMatch(presencePath, /^(?:\/|\.{1,2}(?:\/|$)|\.git(?:\/|$))/)
    }
    assert.equal(getTrellisAgentTool(tool.id), tool)
  }
})

test('看板初始化/Agent-only 只暴露 7 个已支持平台', () => {
  assert.deepEqual(
    [...TRELLIS_SUPPORTED_AGENT_TOOL_IDS],
    ['claude-code', 'codex', 'opencode', 'pi', 'omp', 'antigravity', 'dsh'],
  )
  assert.deepEqual(
    TRELLIS_VISIBLE_AGENT_TOOLS.map((tool) => tool.id),
    [...TRELLIS_SUPPORTED_AGENT_TOOL_IDS],
  )
  const visibleIds = new Set(TRELLIS_VISIBLE_AGENT_TOOLS.map((tool) => tool.id))
  for (const tool of TRELLIS_AGENT_TOOLS) {
    if (!visibleIds.has(tool.id)) {
      assert.equal(
        TRELLIS_VISIBLE_AGENT_TOOLS.some((item) => item.id === tool.id),
        false,
      )
    }
  }
})

test('7 个已支持 Agent 的技能根映射完整且共享根只出现一次', () => {
  const agentIds = TRELLIS_AGENT_SKILL_TARGETS.flatMap((target) => target.agents)
  assert.deepEqual([...new Set(agentIds)].sort(), [...TRELLIS_SUPPORTED_AGENT_TOOL_IDS].sort())
  assert.equal(new Set(TRELLIS_AGENT_SKILL_TARGETS.map((target) => target.root)).size, 6)
  assert.deepEqual(
    TRELLIS_AGENT_SKILL_TARGETS.find((target) => target.root === '.agents/skills')?.agents,
    ['codex', 'pi', 'dsh', 'antigravity'],
  )
  for (const target of TRELLIS_AGENT_SKILL_TARGETS) {
    assert.doesNotMatch(target.root, /^(?:\/|\.{1,2}(?:\/|$))/)
    assert.ok(target.agents.length > 0)
    assert.ok(target.presencePaths.length > 0)
  }
})

test('按当前分支 tree 路径识别已有 Agent，排除共享目录和非法路径', () => {
  assert.deepEqual(
    detectTrellisAgentTools([
      '.codex/hooks/session-start.py',
      '.claude/settings.json',
      '.github/copilot-instructions.md',
      '.snow/agents/trellis.md',
      '.agents/skills/trellis-start/SKILL.md',
    ]),
    ['claude-code', 'codex', 'copilot', 'snow'],
  )
  assert.deepEqual(detectTrellisAgentTools(['.codex']), ['codex'])
  assert.deepEqual(detectTrellisAgentTools(['.codexish/hooks']), [])
  assert.deepEqual(detectTrellisAgentTools(['.codex\\hooks\\session-start.py']), ['codex'])
  assert.deepEqual(detectTrellisAgentTools(['../.codex/config.toml', '/.codex/config.toml']), [])
  assert.deepEqual(detectTrellisAgentTools(null), [])
  assert.deepEqual(detectTrellisAgentTools([42, '']), [])
})

test('Antigravity 2.0 探测识别 .agents/hooks.json 与存量 .agent/，不误判裸 .agents/skills', () => {
  assert.deepEqual(detectTrellisAgentTools(['.agents/hooks.json']), ['antigravity'])
  assert.deepEqual(detectTrellisAgentTools(['.agent/workflows/start.md']), ['antigravity'])
  assert.deepEqual(detectTrellisAgentTools(['.agent/skills/trellis-check/SKILL.md']), [
    'antigravity',
  ])
  assert.deepEqual(detectTrellisAgentTools(['.agents/skills/trellis-start/SKILL.md']), [])
})

test('Pi 只有在扩展和 settings 两个完成标记都存在时才识别为已安装', () => {
  assert.deepEqual(detectTrellisAgentTools(['.pi/agents/trellis-implement.md']), [])
  assert.deepEqual(detectTrellisAgentTools(['.pi/extensions/trellis/index.ts']), [])
  assert.deepEqual(detectTrellisAgentTools(['.pi/settings.json']), [])
  assert.deepEqual(
    detectTrellisAgentTools([
      '.pi/extensions/trellis/index.ts',
      '.pi/settings.json',
      '.pi/agents/trellis-implement.md',
    ]),
    ['pi'],
  )
})

test('Agent 工具输入保序并拒绝空值、未知值和重复值', () => {
  assert.deepEqual(normalizeTrellisAgentTools(['codex', 'opencode']), ['codex', 'opencode'])
  assert.deepEqual(normalizeTrellisAgentTools([' claude-code ']), ['claude-code'])
  assert.throws(() => normalizeTrellisAgentTools([]), /至少选择一项/)
  assert.throws(() => normalizeTrellisAgentTools(null), /必须是数组/)
  assert.throws(() => normalizeTrellisAgentTools([42]), /必须是字符串/)
  assert.throws(() => normalizeTrellisAgentTools(['unknown']), /不支持的 Agent 工具/)
  assert.throws(() => normalizeTrellisAgentTools(['codex', 'codex']), /不能重复选择/)
})
