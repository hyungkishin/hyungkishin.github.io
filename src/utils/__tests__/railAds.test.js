const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")

const load = () => import("../../components/GoogleAdsense/adConfig.mjs")

test("왼쪽 레일은 여백 (폭 - 1240) / 2 안에 광고 160px과 본문 간격, 화면 끝 간격이 들어가는 1640px부터 연다", async () => {
  const { LEFT_RAIL_MIN_WIDTH, ARTICLE_OUTER_MAX, RAIL_AD_GAP, LEFT_RAIL_EDGE } = await load()
  assert.equal(LEFT_RAIL_MIN_WIDTH, 1640)
  const margin = (LEFT_RAIL_MIN_WIDTH - ARTICLE_OUTER_MAX) / 2
  assert.equal(margin - 160 - RAIL_AD_GAP, LEFT_RAIL_EDGE)
})

test("오른쪽 레일은 화면 높이에 맞는 첫 크기를 고르고 목차 220px을 남긴다", async () => {
  const { RAIL_ADS, pickRailAdSize } = await load()
  const viewport = (width, height) => query => {
    const minWidth = Number(query.match(/min-width: (\d+)px/)[1])
    const minHeight = Number(query.match(/min-height: (\d+)px/)[1])
    return width >= minWidth && height >= minHeight
  }
  const tall = pickRailAdSize(RAIL_ADS.right, viewport(1440, 960))
  assert.deepEqual([tall.width, tall.height], [160, 600])
  assert.equal(pickRailAdSize(RAIL_ADS.right, viewport(1440, 955)).height, 250)
  assert.equal(pickRailAdSize(RAIL_ADS.right, viewport(1440, 500)), null)
  assert.equal(pickRailAdSize(RAIL_ADS.right, viewport(1199, 1200)), null)
  for (const size of RAIL_ADS.right) {
    const minHeight = Number(size.query.match(/min-height: (\d+)px/)[1])
    assert.equal(minHeight - 112 - 24 - size.height, 220)
  }
})

test("왼쪽 레일은 1640px 미만이면 광고를 두지 않는다", async () => {
  const { RAIL_ADS, pickRailAdSize } = await load()
  const at = (width, height) => query =>
    width >= Number(query.match(/min-width: (\d+)px/)[1]) && height >= Number(query.match(/min-height: (\d+)px/)[1])
  assert.equal(pickRailAdSize(RAIL_ADS.left, at(1639, 1000)), null)
  assert.equal(pickRailAdSize(RAIL_ADS.left, at(1640, 1000)).width, 160)
})

test("광고 client 값은 설정 상수와 SSR 로더가 같다", async () => {
  const { AD_CLIENT } = await load()
  const ssr = fs.readFileSync(path.join(__dirname, "../../../gatsby-ssr.js"), "utf8")
  assert.match(ssr, new RegExp(`ADSENSE_CLIENT = "${AD_CLIENT}"`))
  const adsTxt = fs.readFileSync(path.join(__dirname, "../../../static/ads.txt"), "utf8")
  assert.match(adsTxt, new RegExp(AD_CLIENT.replace("ca-", "")))
})
