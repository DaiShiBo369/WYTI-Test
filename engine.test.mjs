import test from 'node:test'
import assert from 'node:assert/strict'
import { questions, crossDirections, departmentProfiles } from './catalog.mjs'
import { newRound, evaluate, findCross, dimensions } from './engine.mjs'

const ids = questions.map(q => q.id)
const zero = ids.map(() => 0)

test('24 distinct questions, four three-point options each', () => {
  assert.deepEqual([...ids].sort((a,b) => a-b), Array.from({length:24}, (_,i) => i+1))
  for (const q of questions) {
    assert.equal(q.options.length, 4)
    for (const option of q.options) {
      assert.deepEqual(Object.values(option.scores).sort(), [1, 2])
      assert.ok(Object.keys(option.scores).every(d => dimensions.includes(d)))
    }
  }
})

test('fixed raw score, percentages, cosine and Top 5', () => {
  const result = evaluate(ids, zero)
  assert.deepEqual(result.rawScores, { M:48, D:11, P:5, S:7, V:1 })
  assert.ok(Math.abs(result.scores.M - 200/3) < 1e-10)
  assert.deepEqual(result.topMatches.map(m => m.name),
    ['机械工程','材料科学与工程','测控技术与仪器','微电子科学与工程','集成电路'])
  assert.ok(Math.abs(result.topMatches[0].score - 0.8590072796510554) < 1e-12)
})

test('order, reshuffle and changing a choice do not affect replay', () => {
  const choices = ids.map(id => id % 4)
  const expected = evaluate(ids, choices)
  for (let i = 0; i < 50; i++) {
    const round = newRound()
    for (const q of round) {
      for (const option of q.options) {
        assert.equal(option.text, questions.find(old => old.id === q.id).options[option.id].text)
      }
    }
    assert.deepEqual(evaluate(round.map(q => q.id), round.map(q => q.id % 4)), expected)
  }
  assert.notDeepEqual(evaluate(ids, [0,...choices.slice(1)]).rawScores, expected.rawScores)
})

test('incomplete, duplicate and invalid answers fail closed', () => {
  for (const value of [null, -1, 4, 1.5, '0', undefined]) {
    assert.throws(() => evaluate(ids, [value, ...zero.slice(1)]), RangeError)
  }
  assert.throws(() => evaluate(ids.slice(1), zero), RangeError)
  assert.throws(() => evaluate(ids, zero.slice(1)), RangeError)
  assert.throws(() => evaluate([2, ...ids.slice(1)], zero), RangeError)
})

test('cross lookups work in either order with an inclusive 12% relative gap', () => {
  for (const [pair, direction] of Object.entries(crossDirections)) {
    const [a,b] = pair.split('-')
    for (const [name, other] of [[a,b],[b,a]]) {
      assert.equal(findCross({name,score:1}, {name:other,score:0.88}), direction)
      assert.equal(findCross({name,score:1}, {name:other,score:0.8799}), undefined)
    }
  }
})

// Each digit is the original option index in catalog order (question 15 precedes 14).
const examples = `201200132023202310113223 工业工程
223020002120332122220101 计算物理与核数据科学
133132101032201202300210 集成电路
113102011213330032221103 工程物理
020302021210030102100132 机械工程
032113310131212212233103 微电子科学与工程
333222302122211130203332 环境工程
210023310312022233222310 能源与动力工程
301221230321301021200311 智能感知与物联网
231003232120031130033032 环境材料与绿色技术
111211331213022032202310 工业智能与数字化运营
110212021201323002103300 精密机械与智能装备
330232100010201023033212 材料科学与工程
332101103323221212310230 软件工程
103131311011213311313321 电气工程及其自动化
110113302131223233230011 智能电网与电力信息
132203233221123233213322 新型电力系统与能源互联网
312111230033001013302101 测控技术与仪器
220223232102003011300323 智能制造与生产系统`

test('real answers reach all 11 majors and 8 joint directions', () => {
  const names = new Set()
  for (const row of examples.split('\n')) {
    const [digits, name] = row.split(' ')
    const r = evaluate(ids, Array.from(digits, Number))
    assert.equal(r.resultName, name)
    assert.ok(r.topMatches.every(m => m.score >= 0 && m.score <= 1))
    assert.ok(r.matchedDepts.every(d => r.topMatches.some(m => m.name === d)))
    names.add(name)
  }
  assert.deepEqual(names, new Set([...Object.keys(departmentProfiles), ...Object.values(crossDirections).map(d => d.name)]))
  const outside = evaluate(ids, Array.from('030021302210300223030133', Number))
  assert.equal(outside.resultType, 'single')
})
