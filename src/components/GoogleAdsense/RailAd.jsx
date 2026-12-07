import React, { useEffect, useState } from "react"
import styled from "styled-components"

import { AD_CLIENT, RAIL_SLOT, RAIL_ADS, pickRailAdSize } from "./adConfig.mjs"

// 채워지기 전에는 흐름 밖에서 보이지 않게 둔다. AdSense가 상자 폭을 재야 하므로 display: none은 쓰지 않는다.
// 광고가 차면(filled) 제자리를 차지하고, 비면(unfilled) 상자를 없앤다. 스크립트가 막혀 상태가 안 붙으면
// 계속 보이지 않는 채로 남아 목차 높이도 줄이지 않는다.
const Slot = styled.div`
  position: absolute;
  top: 0;
  left: 0;
  visibility: hidden;
  pointer-events: none;

  &:has(ins[data-ad-status="filled"]) {
    position: static;
    visibility: visible;
    pointer-events: auto;
  }
  &:has(ins[data-ad-status="unfilled"]) {
    display: none;
  }
  &[hidden] {
    display: none;
  }
`

const RailAd = ({ placement, className }) => {
  const [size, setSize] = useState(null)
  const [fits, setFits] = useState(true)

  useEffect(() => {
    const picked = pickRailAdSize(RAIL_ADS[placement], query => window.matchMedia(query).matches)
    if (!picked) return undefined
    setSize(picked)
    // 크기는 처음 고른 것으로 유지하고, 창이 줄어 더는 맞지 않으면 숨기기만 한다.
    const media = window.matchMedia(picked.query)
    const sync = () => setFits(media.matches)
    media.addEventListener("change", sync)
    return () => media.removeEventListener("change", sync)
  }, [placement])

  useEffect(() => {
    if (!size) return
    try {
      // eslint-disable-next-line no-extra-semi
      ;(window.adsbygoogle = window.adsbygoogle || []).push({})
    } catch (e) {
      if (process.env.NODE_ENV !== "production") console.error("AdvertiseError", e)
    }
  }, [size])

  if (!size) return null
  return (
    <Slot className={className} hidden={!fits} data-rail-ad={placement}>
      <ins
        className="adsbygoogle"
        style={{ display: "block", width: size.width, height: size.height }}
        data-ad-client={AD_CLIENT}
        data-ad-slot={RAIL_SLOT}
      />
    </Slot>
  )
}

export default RailAd
