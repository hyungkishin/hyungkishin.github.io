import React from "react"
import ReadingLink from "components/ReadingLink"

const SeriesPostList = ({ posts }) => (
  <ol className="series-chapters" aria-label="연재 목차">
    {posts.map((post, index) => {
      const { title, date, isoDate, description } = post.frontmatter
      return (
        <li key={post.id || post.fields.slug}>
          <ReadingLink to={post.fields.slug}>
            <span className="series-chapter-number" aria-hidden="true">{index + 1}</span>
            <div>
              <h2>{title}</h2>
              <p>{description || post.excerpt}</p>
              <time dateTime={isoDate}>{date}</time>
            </div>
          </ReadingLink>
        </li>
      )
    })}
  </ol>
)

export default SeriesPostList
