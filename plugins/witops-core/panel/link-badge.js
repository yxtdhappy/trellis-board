/**
 * 外部关联徽标的状态语义。
 *
 * 面板只展示，不解释命名空间；冲突与预占都来自服务端派生结果。
 */
;(function attach(globalScope) {
  'use strict'

  const STATE_HINTS = {
    conflict: {
      label: '冲突',
      className: 'is-warn',
      hint: '外部内容被多个任务同时声明，需在 Trellis 侧裁决',
    },
    reserved: {
      label: '待同步',
      className: 'is-pending',
      hint: '预占中，等待落盘确认',
    },
  }

  function describe(task) {
    const state = String(task?.state || '')
    const hint = STATE_HINTS[state] || null
    return {
      state: state || 'active',
      label: hint ? hint.label : '',
      className: hint ? hint.className : '',
      hint: hint ? hint.hint : '',
    }
  }

  const api = { describe, states: Object.keys(STATE_HINTS) }
  if (typeof module === 'object' && module.exports) module.exports = api
  else globalScope.WitopsLinkBadge = api
})(typeof globalThis === 'object' ? globalThis : this)
