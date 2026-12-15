import {
  questions, departmentProfiles, departmentDescriptions, departmentGrowth, crossDirections,
} from './catalog.mjs'

export const version = 'v2'
export const dimensions = ['M', 'D', 'P', 'S', 'V']

const dimAdvice = {
  M: "尝试参加工程实践、动手制作等活动，培养操作能力和空间想象能力。",
  D: "加强逻辑推理训练，学习用结构化方法拆解问题，培养抽象思维能力。",
  P: "夯实数理基础，重视理论推导和概念理解，培养从原理出发分析问题的习惯。",
  S: "关注系统层面的问题，学习用全局视角分析复杂工程，提升统筹协调能力。",
  V: "多关注工程技术背后的社会价值和公共意义，培养人文关怀意识。"
};


// Store the original zero-based option index, independent of presentation order.
export function shuffle(items) {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

export function newRound() {
  return shuffle(questions).map(q => ({
    ...q,
    options: shuffle(q.options.map((option, id) => ({ ...option, id }))),
  }))
}

export function findCross(first, second) {
  if (first.score <= 0 || second.score < first.score * 0.88) return undefined
  return crossDirections[first.name + '-' + second.name]
    ?? crossDirections[second.name + '-' + first.name]
}

function dot(a, b) {
  return dimensions.reduce((sum, key) => sum + a[key] * b[key], 0)
}

export function evaluate(order, answers) {
  if (order.length !== questions.length || answers.length !== questions.length) {
    throw new RangeError('答卷长度与题库不符')
  }
  const choices = new Map()
  for (let i = 0; i < order.length; i++) choices.set(order[i], answers[i])
  const rawScores = Object.fromEntries(dimensions.map(key => [key, 0]))
  for (const q of questions) {
    const id = choices.get(q.id)
    if (!Number.isInteger(id) || !q.options[id]) throw new RangeError('题号或选项无效')
    for (const [key, value] of Object.entries(q.options[id].scores)) rawScores[key] += value
  }
  const total = dimensions.reduce((sum, key) => sum + rawScores[key], 0)
  const scores = Object.fromEntries(dimensions.map(key => [key, rawScores[key] * 100 / total]))
  const norm2 = dot(rawScores, rawScores)
  // Raw points have the same direction as the percentage vector. Stable ties follow catalog order.
  const topMatches = Object.entries(departmentProfiles).map(([name, profile]) => ({
    name,
    score: Math.min(1, dot(rawScores, profile) / Math.sqrt(norm2 * dot(profile, profile))),
  })).sort((a, b) => b.score - a.score).slice(0, 5)

  const [first, second, third] = topMatches
  // Mechanical and industrial engineering never occupy the first two slots together.
  // Allow a near-tied third choice only when the leading pair has no direction.
  const partner = findCross(first, second) ? second
    : second.score - third.score <= 0.01 ? third : null
  const cross = partner && findCross(first, partner)
  const minDim = dimensions.reduce((a, b) => scores[b] < scores[a] ? b : a)
  return {
    resultType: cross ? 'cross' : 'single',
    resultName: cross?.name ?? first.name,
    resultDesc: cross?.description ?? departmentDescriptions[first.name],
    resultGrowth: cross?.growth ?? departmentGrowth[first.name],
    matchedDepts: cross ? [first.name, partner.name] : [first.name],
    topMatches, scores, rawScores, minDim, minScore: scores[minDim],
    supplementaryAdvice: dimAdvice[minDim],
  }
}
