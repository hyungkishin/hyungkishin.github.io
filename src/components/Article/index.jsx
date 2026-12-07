import styled from "styled-components"

import Header from "./Header"
import Series from "./Series"
import Body from "./Body"
import Footer from "./Footer"

const Article = styled.article`
  width: min(100%, 696px);
  margin-inline: auto;
  min-width: 0;

  /* 넓은 레이아웃: 폭은 main이 정한다. 1200px부터는 오른쪽에 목차(194px + 간격 38px) 자리를 남긴다. */
  ${props => props.$wide && "width: 100%;"}
  @media (min-width: 1200px) {
    ${props => props.$wide && `
      width: min(calc(100% - 240px), 1000px);
      margin-inline: 0;
    `}
  }
`

Article.Header = Header
Article.Series = Series
Article.Body = Body
Article.Footer = Footer

export default Article
