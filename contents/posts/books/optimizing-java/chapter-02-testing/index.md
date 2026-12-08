---
title: "2장. 성능 테스트는 무엇을 물어야 할까"
description: "설정이 맞는지 어떻게 확인하냐는 질문에 '모니터링, 부하 테스트'라고 두 번 답했다. 2장을 읽고 보니 빠진 건 도구가 아니라 숫자로 답할 수 있는 질문이었다. 뭄바이에서 잰 180ms 사례와 함께 정리했다."
date: 2026-11-07
update: 2026-12-08
tags:
  - 독서
  - JVM
  - 성능 테스트
---

"이 설정이 맞는지 어떻게 확인하나요?"라는 질문에 나는 이렇게 답했다.

> 모니터링으로 판단, 부하테스트 혹은 라이브 모니터링

같은 식의 답을 두 번 했는데, 무엇을 확인할지는 한 번도 말하지 않았다.

성능 테스트는 종류마다 묻는 질문이 다르다. 지연 테스트는 고객이 얼마나 기다리는지를, 내구 테스트는 오래 돌리면 무엇이 쌓이는지를 묻는다.

내 답을 숫자로 답할 수 있는 질문으로 고치면 이렇게 된다. "초당 1,000건을 30분 동안 넣었을 때 p99가 200ms 아래인가?" 테스트 종류별 질문은 [키워드 학습 1편](/books/keyword-study/01-performance/)의 2-01부터 2-07까지에 정리했다.

## 뭄바이에서 잰 180ms

2장 「Systematic error」 절에서 읽은 사례다. JSON을 주고받는 웹 서비스 여러 개에 부하 테스트를 걸었더니, 하나만 빼고 응답 시간이 모두 180ms 근처에 모였다. 서비스마다 하는 일의 양은 꽤 달랐는데도 그랬다.

서비스는 런던에 있었고, 부하 생성기는 인도 뭄바이에서 돌았다. 두 도시 사이의 왕복 네트워크 지연이 120~150ms다. 같은 테스트를 런던에서 다시 돌리자 이 효과는 사라졌다.

![뭄바이에서 런던의 서비스 세 개를 재면 막대마다 120~150ms의 왕복 네트워크 지연이 먼저 깔리고, 그 위에 각 서비스의 처리 시간이 얹힌다. 세 막대는 모두 180ms 근처로 비슷해 보인다. 부하 생성기를 런던으로 옮기면 네트워크 구간이 빠지고, 서비스마다 다른 처리 시간이 드러난다.](./systematic-error.svg)

모든 측정값에 같은 양이 더해지는 이런 오차를 계통 오차라고 하고, 여러 번 재서 평균을 내도 줄지 않는다(2-14).

네트워크 몫이 얼마인지는 `curl -w`로 연결 시간과 첫 바이트 시간을 따로 찍어 보면 가늠할 수 있다.

```sh
curl -o /dev/null -s -w 'connect=%{time_connect}s ttfb=%{time_starttransfer}s total=%{time_total}s\n' https://<서비스 주소>/<경로>
```

`time_connect`는 TCP 연결을 맺는 시간이라 대략 왕복 한 번이다. `ttfb`에서 이 값을 빼고 남는 시간에는 TLS 핸드셰이크와 서비스 처리 시간이 섞여 있다.

## 평균이 2,715인데 최댓값이 36,438

책에 실린 HdrHistogram 출력은 GC 사이의 간격 369개를 모은 것이다. 평균이 2,715.12, 표준편차가 2,875.87, 최댓값이 36,438.02다. 표준편차가 평균보다 크다.

JVM의 응답 시간은 이렇게 한쪽으로 길게 늘어진다. JIT 컴파일이 끝나고 GC도 없는 경우가 가장 빠른데, 그보다 우연히 더 빠른 호출은 없기 때문이다. 그래서 평균 대신 50%, 90%, 99%, 99.9%처럼 백분위를 본다(2-15).

느린 요청이 아예 기록에서 빠지기도 한다. 응답을 받아야 다음 요청을 보내는 부하 생성기는 서버가 멈춘 동안 요청을 보내지 않는다. 이걸 coordinated omission이라고 부른다(2-18).

## 참고자료

- 『Optimizing Cloud Native Java』 2장, 「Types of Performance Tests」, 「Top-Down Performance」, 「Java-Specific Issues」, 「Systematic error」, 「Non-Normal Statistics」, 「Interpretation of Statistics」, 「Cognitive Biases and Performance Testing」
- [curl의 -w 출력 변수](https://curl.se/docs/manpage.html#-w)
- [HdrHistogram 자바 구현](https://github.com/HdrHistogram/HdrHistogram)
- Andy Georges, Dries Buytaert, Lieven Eeckhout, 「Statistically Rigorous Java Performance Evaluation」, OOPSLA 2007
