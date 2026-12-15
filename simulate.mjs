import { questions } from './catalog.mjs'
import { evaluate } from './engine.mjs'

const rounds = Number(process.argv[2] ?? 200000)
if (!Number.isSafeInteger(rounds) || rounds <= 0) throw new Error('请输入正整数')
const ids = questions.map(q => q.id)
const counts = new Map()
let seed = 42
for (let i = 0; i < rounds; i++) {
  const answers = questions.map(q => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed / 2 ** 32 * q.options.length)
  })
  const { resultName } = evaluate(ids, answers)
  counts.set(resultName, (counts.get(resultName) ?? 0) + 1)
}
console.log('均匀随机选项模拟，非用户数据。答卷数', rounds)
for (const [name, count] of [...counts].sort((a,b) => b[1]-a[1])) {
  console.log(name, count, (count / rounds * 100).toFixed(3) + '%')
}
