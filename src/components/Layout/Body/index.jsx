import React from "react"

export default function Body({ children, wide, articleWide }) {
  const className = ["journal-main", wide && "wide", articleWide && "article-wide"].filter(Boolean).join(" ")
  return <main id="main-content" tabIndex="-1" className={className}>{children}</main>
}
