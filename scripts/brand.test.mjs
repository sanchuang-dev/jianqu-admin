import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { brandPlan, syncBrand } from './brand.mjs'

test('one brand config drives both frontends, icons and stable technical identity', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brand-test-'))
  try {
    const paths = ['brand.json', 'dev-ports.json', 'apps/admin/index.html']
    const hasWeb = JSON.parse(readFileSync(new URL('../dev-ports.json', import.meta.url), 'utf8')).web !== undefined
    if (hasWeb) paths.push('apps/web/package.json', 'apps/web/index.html', 'apps/web/src/manifest.json', 'apps/web/src/pages.json')
    for (const path of paths) {
      const target = join(dir, path)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, readFileSync(new URL('../' + path, import.meta.url)))
    }
    const config = JSON.parse(readFileSync(join(dir, 'brand.json'), 'utf8'))
    config.name = '新品牌 & Co'
    config.mark = 'N'
    config.admin.primary = '#123456'
    if (hasWeb) config.web.colors.brand = '#654321'
    const identity = config.appId
    writeFileSync(join(dir, 'brand.json'), JSON.stringify(config))
    assert.throws(() => syncBrand(dir, true), /out of sync/)
    syncBrand(dir)
    assert.deepEqual(syncBrand(dir, true), [])
    const plan = brandPlan(dir)
    assert.match(plan.get('apps/admin/index.html'), /新品牌 &amp; Co/)
    assert.match(plan.get('apps/admin/public/brand/logo.svg'), /#123456/)
    if (hasWeb) {
      assert.match(plan.get('apps/web/index.html'), /新品牌 &amp; Co/)
      assert.match(plan.get('apps/web/src/brand.generated.css'), /#654321/)
      assert.equal(JSON.parse(plan.get('apps/web/src/manifest.json')).name, config.name)
      assert.equal(JSON.parse(plan.get('apps/web/src/pages.json')).pages[0].style.navigationBarTitleText, config.name)
      rmSync(join(dir, 'apps/web'), { recursive: true, force: true })
      const ports = JSON.parse(readFileSync(join(dir, 'dev-ports.json'), 'utf8'))
      delete ports.web
      writeFileSync(join(dir, 'dev-ports.json'), JSON.stringify(ports))
      delete config.web
      writeFileSync(join(dir, 'brand.json'), JSON.stringify(config))
      syncBrand(dir)
      assert.ok(![...brandPlan(dir).keys()].some(path => path.startsWith('apps/web/')))
      assert.deepEqual(syncBrand(dir, true), [])
    } else {
      assert.ok(![...plan.keys()].some(path => path.startsWith('apps/web/')))
    }
    assert.match(plan.get('apps/api/src/brand.generated.ts'), new RegExp('"appId": "' + identity + '"'))
    config.appId = 'new-app'
    writeFileSync(join(dir, 'brand.json'), JSON.stringify(config))
    assert.match(brandPlan(dir).get('apps/api/src/brand.generated.ts'), /"appId": "new-app"/)
    config.appId = 'bad id'
    writeFileSync(join(dir, 'brand.json'), JSON.stringify(config))
    assert.throws(() => brandPlan(dir), /Invalid brand field: appId/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
