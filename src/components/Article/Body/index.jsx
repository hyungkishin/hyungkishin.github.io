import React, { useState, useEffect, useMemo, useCallback, useRef } from "react"
import styled, { useTheme } from "styled-components"
import mediumZoom from "medium-zoom"
import mermaid from "mermaid"

import Toc from "./Toc"
import prepareDiagrams, { playOnView } from "./prepareDiagrams.mjs"
import "../../../series-reader/diagram.css"
import StyledMarkdown from "./StyledMarkdown"
import PrismTheme from "./PrismTheme"
import GoogleAdvertise from "components/GoogleAdsense"
import RailAd from "components/GoogleAdsense/RailAd"
import {
  AD_CLIENT,
  ARTICLE_BOTTOM_SLOT,
  LEFT_RAIL_MIN_WIDTH,
  RAIL_AD_GAP,
} from "components/GoogleAdsense/adConfig.mjs"
import TextToSpeech from "./TextToSpeech"

const Wrapper = styled.div`
  position: relative;
  margin-bottom: 35px;

  .medium-zoom-overlay {
    z-index: 1000;
  }

  .medium-zoom-image--opened {
    z-index: 1001;
  }
`

const PostBottomAdWrapper = styled.div`
  margin-top: 40px;

  &:has(ins[data-ad-status="unfilled"]) {
    display: none;
  }
`

/* 1200px부터 본문 칼럼 오른쪽 194px 칼럼에 목차와 그 아래 광고를 함께 붙인다.
   그보다 좁으면 목차는 본문 위에 그대로 놓이고 레일 광고는 없다. */
const RightRail = styled.div`
  display: contents;

  @media (min-width: 1200px) {
    display: block;
    position: absolute;
    inset: 0 auto 0 calc(100% + 38px);
    width: 194px;
  }
`

const RightRailSticky = styled.div`
  display: contents;

  @media (min-width: 1200px) {
    position: sticky;
    top: 90px;
    display: flex;
    flex-direction: column;
    gap: ${RAIL_AD_GAP}px;
    max-height: calc(100vh - 112px);
  }
`

/* 왼쪽 여백에 광고와 양쪽 간격이 모두 들어가는 폭에서만 연다. */
const LeftRail = styled.div`
  display: none;

  @media (min-width: ${LEFT_RAIL_MIN_WIDTH}px) {
    display: block;
    position: absolute;
    top: 0;
    bottom: 0;
    right: calc(100% + ${RAIL_AD_GAP}px);
    width: 160px;
  }
`

const LeftRailSticky = styled.div`
  position: sticky;
  top: 90px;
`

const Body = ({ html, slug, plainImages }) => {
  const [toc, setToc] = useState([])
  const theme = useTheme()
  const ref = useRef(null)

  useEffect(() => {
    const scrollToFragment = () => {
      const hash = window.location.hash.slice(1)
      if (!hash) return
      const target = document.getElementById(hash)
      if (target && ref.current?.contains(target)) target.scrollIntoView()
    }
    const frame = window.requestAnimationFrame(scrollToFragment)
    window.addEventListener("hashchange", scrollToFragment)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener("hashchange", scrollToFragment)
    }
  }, [toc])

  const zoom = useMemo(() => {
    if (plainImages || typeof window === "undefined") return null
    return mediumZoom({
      background: theme.colors.zoomBackground,
      margin: 24,
    })
  }, [plainImages, theme.colors.zoomBackground])

  const renderMermaid = useCallback(async () => {
    const codeBlocks = ref.current.querySelectorAll("pre code.language-mermaid")
    if (codeBlocks.length === 0) return

    mermaid.initialize({
      startOnLoad: false,
      theme: "base",
      themeVariables: {
        background: "#ffffff",
        primaryColor: "#f1f6ff",
        primaryTextColor: "#101d35",
        primaryBorderColor: "#6187d2",
        secondaryColor: "#ffffff",
        secondaryBorderColor: "#88a1c5",
        tertiaryColor: "#f8faff",
        tertiaryBorderColor: "#b5c8e8",
        lineColor: "#435f91",
        edgeLabelBackground: "#ffffff",
        actorBkg: "#f1f6ff",
        actorBorder: "#6187d2",
        actorTextColor: "#101d35",
        actorLineColor: "#88a1c5",
        signalColor: "#435f91",
        signalTextColor: "#101d35",
        noteBkgColor: "#edf3ff",
        noteBorderColor: "#88a1c5",
        noteTextColor: "#101d35",
        fontFamily: 'Pretendard, "Apple SD Gothic Neo", sans-serif',
      },
    })

    for (let i = 0; i < codeBlocks.length; i++) {
      const code = codeBlocks[i]
      const pre = code.parentElement
      if (!pre || pre.dataset.mermaidProcessed) continue
      pre.dataset.mermaidProcessed = "true"

      const graphDefinition = code.textContent
      const id = `mermaid-${Date.now()}-${i}`

      try {
        const { svg } = await mermaid.render(id, graphDefinition)
        // mermaid가 DOM에 남긴 임시 컨테이너 제거
        const tempEl = document.getElementById("d" + id)
        if (tempEl) tempEl.remove()

        const wrapper = document.createElement("div")
        wrapper.className = "mermaid-diagram"
        wrapper.innerHTML = svg
        wrapper.tabIndex = 0
        wrapper.setAttribute("role", "region")
        wrapper.setAttribute("aria-label", "본문 다이어그램")
        const chart = wrapper.querySelector("svg")
        const width = chart?.viewBox.baseVal.width
        if (width) wrapper.style.setProperty("--chart-width", `${Math.ceil(width * 0.9)}px`)
        pre.replaceWith(wrapper)
      } catch {
        // 렌더링 실패 시 코드블록 유지.
        // mermaid가 body에 남긴 에러 SVG 컨테이너도 지운다.
        // SPA 라우팅에서는 이 잔재가 다른 글 위까지 따라다닌다.
        const tempEl = document.getElementById("d" + id)
        if (tempEl) tempEl.remove()
        const orphan = document.getElementById(id)
        if (orphan) orphan.remove()
      }
    }
  }, [])

  useEffect(() => {
    const unbindDiagrams = plainImages ? playOnView(ref.current, window) : prepareDiagrams(ref.current, window)
    ref.current.querySelectorAll("table").forEach(table => {
      if (table.parentElement.classList.contains("table-scroll")) return
      const scroll = document.createElement("div")
      scroll.className = "table-scroll"
      scroll.tabIndex = 0
      scroll.setAttribute("role", "region")
      scroll.setAttribute("aria-label", table.caption?.textContent || "표 가로 스크롤")
      table.replaceWith(scroll)
      scroll.appendChild(table)
    })
    const sections = [...ref.current.querySelectorAll(":scope > h2, :scope > h3")]
    setToc(sections.map((heading, index) => {
      if (!heading.id) heading.id = `article-section-${index + 1}`
      return { id: heading.id, text: heading.textContent, depth: heading.tagName.slice(1) }
    }))
    return unbindDiagrams
  }, [html, plainImages])

  useEffect(() => {
    renderMermaid()

    if (zoom) {
      zoom.detach()
      zoom.attach("#article-body img:not(.no-zoom, object img)")
    }

    return () => {
      if (zoom) zoom.detach()
    }
  }, [html, zoom, renderMermaid])

  return (
    <Wrapper>
      <RightRail>
        <RightRailSticky>
          <Toc items={toc} />
          <RailAd key={slug} placement="right" />
        </RightRailSticky>
      </RightRail>

      <LeftRail>
        <LeftRailSticky>
          <RailAd key={slug} placement="left" />
        </LeftRailSticky>
      </LeftRail>

      <PrismTheme />

      <TextToSpeech slug={slug} />

      <StyledMarkdown
        id="article-body"
        $plainImages={plainImages}
        dangerouslySetInnerHTML={{ __html: html }}
        itemProp="articleBody"
        ref={ref}
      />

      <PostBottomAdWrapper>
        <GoogleAdvertise
          key={slug}
          client={AD_CLIENT}
          slot={ARTICLE_BOTTOM_SLOT}
          format="auto"
          responsive="true"
        />
      </PostBottomAdWrapper>
    </Wrapper>
  )
}

export default Body
