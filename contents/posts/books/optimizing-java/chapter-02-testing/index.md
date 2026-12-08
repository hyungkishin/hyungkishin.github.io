---
title: "2장. 성능 테스트는 무엇을 물어야 할까"
description: "설정이 맞는지 어떻게 확인하냐는 질문에 두 번 다 '모니터링'이라고 답했다. 뭄바이에서 잰 180ms를 읽고 그 답에 뭐가 빠졌는지 알았다."
date: 2026-11-07
update: 2026-12-08
tags:
  - 독서
  - JVM
  - 성능 테스트
---

11월에 한 번, 12월에 또 한 번 같은 답을 했다. 설정이 맞는지 어떻게 확인하냐는 질문이었다.

> 모니터링으로 판단, 부하테스트 혹은 라이브 모니터링

도구 이름은 있는데 뭘 볼지가 없다.

2장의 뭄바이 사례가 딱 그 모양이다. 런던에 있는 JSON 서비스 여러 개에 부하 테스트를 걸었더니, 하나 빼고 전부 응답 시간이 180ms 근처에 모였다. 하는 일은 서비스마다 꽤 다른데도.

부하 생성기가 뭄바이에서 돌고 있었다. 두 도시 왕복이 120~150ms다. 런던에서 다시 돌리자 그 효과는 사라졌다.

![뭄바이에서 런던의 서비스 세 개를 재면 막대마다 120~150ms의 왕복 네트워크 지연이 먼저 깔리고, 그 위에 각 서비스의 처리 시간이 얹힌다. 세 막대는 모두 180ms 근처로 비슷해 보인다. 부하 생성기를 런던으로 옮기면 네트워크 구간이 빠지고, 서비스마다 다른 처리 시간이 드러난다.](./systematic-error.svg)

부하 테스트는 했는데, 잰 건 네트워크였던 거다. 모든 값에 같은 양이 얹히는 계통 오차라서 여러 번 재서 평균을 내도 안 줄어든다.

그래서 내 답을 질문으로 바꿔 봤다. "초당 1,000건을 30분 동안 넣었을 때 p99가 200ms 아래인가?" 이렇게 써 놓아야 어디서 무엇을 잴지가 정해진다.

테스트 종류별 질문은 [키워드 학습 1편](/books/keyword-study/01-performance/)의 2-01부터.

## 참고자료

- 『Optimizing Cloud Native Java』 2장, 「Types of Performance Tests」, 「Top-Down Performance」, 「Java-Specific Issues」, 「Systematic error」, 「Non-Normal Statistics」, 「Interpretation of Statistics」, 「Cognitive Biases and Performance Testing」
- [curl의 -w 출력 변수](https://curl.se/docs/manpage.html#-w)
- [HdrHistogram 자바 구현](https://github.com/HdrHistogram/HdrHistogram)
- Andy Georges, Dries Buytaert, Lieven Eeckhout, 「Statistically Rigorous Java Performance Evaluation」, OOPSLA 2007
