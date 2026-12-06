/** 码空间行为验证。 */
import { codeSpaceOf, codeSpaceLabel } from '../lib/encoder.js'

let pass = 0
let fail = 0
const check = (name, got, want) => {
  if (got === want) { pass++; console.log(`  OK  ${name.padEnd(26)} ${got}`) }
  else { fail++; console.log(`  XX  ${name.padEnd(26)} got=${got} want=${want}`) }
}

console.log('=== 码空间标识 ===')
check('lightweight', codeSpaceOf({ engine: 'lexical' }), 'lexical')
check('python semantic', codeSpaceOf({ engine: 'semantic' }), 'semantic')
check('native fp32', codeSpaceOf({ engine: 'native', modelTag: 'fp32' }), 'native:fp32')
check('native int8', codeSpaceOf({ engine: 'native', modelTag: 'int8' }), 'native:int8')
check('native 无标签（老段）', codeSpaceOf({ engine: 'native' }), 'native:fp32')
check('完全无字段（老索引）', codeSpaceOf({}), 'semantic')

console.log('\n=== 显示名 ===')
check('lexical', codeSpaceLabel('lexical'), '轻量')
check('semantic', codeSpaceLabel('semantic'), '语义')
check('native:fp32', codeSpaceLabel('native:fp32'), '原生')
check('native:int8', codeSpaceLabel('native:int8'), '原生(int8)')
check('未知空间原样返回', codeSpaceLabel('foo'), 'foo')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
