import React from "react"

export default function Body({ children, wide, article }) {
  const className = ["journal-main", wide && "wide", article && "article"].filter(Boolean).join(" ")
  return <main id="main-content" tabIndex="-1" className={className}>{children}</main>
}
