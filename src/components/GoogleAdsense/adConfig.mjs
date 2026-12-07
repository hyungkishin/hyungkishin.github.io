// 광고 설정은 이 파일 한 곳에서 바꾼다.
// AdSense에서 세로 광고 단위를 새로 만들면 RAIL_SLOT만 그 단위의 slot ID로 바꾼다.
// 그 전까지는 본문 반응형 단위를 레일에서도 고정 크기로 쓴다(반응형 단위에 width와 height를 주는 방식).
export const AD_CLIENT = "ca-pub-2692445439426078"
export const ARTICLE_BOTTOM_SLOT = "2295339271"
export const RAIL_SLOT = "2295339271"

// 글 화면 폭 규칙(journal.css): 1200px부터 바깥 폭 min(1240px, 100% - 80px), 본문 칼럼 1000px,
// 오른쪽 목차 칼럼 194px(간격 38px). 레일 광고 수치는 이 규칙에서 나온다.
export const ARTICLE_OUTER_MAX = 1240
export const DESKTOP_MIN_WIDTH = 1200
const TOC_TOP_OFFSET = 112 // 목차 sticky top 90px + 아래 여백 22px
const TOC_MIN_HEIGHT = 220 // 광고가 붙어도 목차가 이만큼은 보이게 남긴다
export const RAIL_AD_GAP = 24 // 목차와 광고 사이, 왼쪽 광고와 본문 사이
export const LEFT_RAIL_EDGE = 16 // 왼쪽 광고와 화면 끝 사이

const SKYSCRAPER = { width: 160, height: 600 }
const SMALL_RECT = { width: 194, height: 250 }

const rightRailMinHeight = ({ height }) => TOC_TOP_OFFSET + TOC_MIN_HEIGHT + RAIL_AD_GAP + height

// 왼쪽 여백 (vw - 1240) / 2 안에 광고, 본문 간격, 화면 끝 간격이 모두 들어가는 최소 폭
export const LEFT_RAIL_MIN_WIDTH = ARTICLE_OUTER_MAX + 2 * (SKYSCRAPER.width + RAIL_AD_GAP + LEFT_RAIL_EDGE)

// 크기는 위에서부터 처음 맞는 것을 고른다. 맞는 크기가 없으면 그 레일에는 광고를 두지 않는다.
export const RAIL_ADS = {
  right: [
    { ...SKYSCRAPER, query: `(min-width: ${DESKTOP_MIN_WIDTH}px) and (min-height: ${rightRailMinHeight(SKYSCRAPER)}px)` },
    { ...SMALL_RECT, query: `(min-width: ${DESKTOP_MIN_WIDTH}px) and (min-height: ${rightRailMinHeight(SMALL_RECT)}px)` },
  ],
  left: [
    { ...SKYSCRAPER, query: `(min-width: ${LEFT_RAIL_MIN_WIDTH}px) and (min-height: ${90 + SKYSCRAPER.height + 22}px)` },
  ],
}

export const pickRailAdSize = (sizes, matches) => sizes.find(size => matches(size.query)) || null
