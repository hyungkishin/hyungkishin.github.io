import React from "react"
import ReadingLink from "components/ReadingLink"
import SeriesPostList from "components/SeriesPostList"
import { sortSeriesPosts } from "utils/seriesRules"

// 스타일은 journal.css의 시리즈 목차 규칙을 송금 시리즈 정적 리더와 함께 쓴다.
const SeriesDetail = ({ rule, posts }) => {
  const sorted = sortSeriesPosts(rule, posts)
  return (
    <div className="series-page-column">
      <header className="series-page-header">
        <ReadingLink to="/#series">시리즈 목록</ReadingLink>
        <h1>{rule.name}</h1>
        {rule.tagline && <p>{rule.tagline}</p>}
        <p className="series-count">연재 {sorted.length}편</p>
      </header>
      {sorted.length ? <SeriesPostList posts={sorted} /> : <p>아직 등록된 글이 없습니다.</p>}
    </div>
  )
}
export default SeriesDetail
