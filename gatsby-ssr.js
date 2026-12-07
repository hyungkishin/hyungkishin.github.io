/**
 * Implement Gatsby's SSR (Server Side Rendering) APIs in this file.
 *
 * See: https://www.gatsbyjs.com/docs/ssr-apis/
 */
const React = require("react")

// 광고 자리(<ins class="adsbygoogle">)는 글 화면에 있지만 이 로더가 없으면 아무것도 채워지지 않는다.
// client 값은 src/components/GoogleAdsense/adConfig.mjs의 AD_CLIENT와 같아야 한다.
const ADSENSE_CLIENT = "ca-pub-2692445439426078"

// 모든 페이지 <html>에 한국어 lang을 박아 검색·AI 크롤러가 언어를 정확히 인식하게 한다.
exports.onRenderBody = ({ setHtmlAttributes, setHeadComponents }) => {
  setHtmlAttributes({ lang: "ko" })
  setHeadComponents([
    <script
      key="adsbygoogle"
      async
      src={`https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}`}
      crossOrigin="anonymous"
    />,
  ])
}
