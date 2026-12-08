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

같은 식의 답을 두 번 했다. 『Optimizing Cloud Native Java』 2장을 읽은 뒤 다시 보니 무엇을 확인할지가 빠져 있었다.

## 질문이 먼저다

2장은 성능 테스트를 지연, 처리량, 스트레스, 부하, 내구, 용량 계획, 저하 테스트로 나눈다. 테스트마다 묻는 질문이 다르다. 지연 테스트는 고객이 얼마나 기다리는지를, 내구 테스트는 오래 돌리면 무엇이 쌓이는지를 묻는다.

내 답을 숫자로 답할 수 있는 질문으로 고치면 이렇게 된다. "초당 1,000건을 30분 동안 넣었을 때 p99가 200ms 아래인가?"

테스트 종류별 질문은 [키워드 학습 1편](/books/keyword-study/01-performance/)의 2-01부터 2-07까지에 정리했다.

## 모두 180ms에 모였다

2장 「Systematic error」 절에 이런 사례가 있다. JSON을 주고받는 웹 서비스 여러 개에 부하 테스트를 걸었더니, 하나만 빼고 응답 시간이 모두 180ms 근처에 모였다. 서비스마다 하는 일의 양은 꽤 달랐는데도 그랬다.

서비스는 런던에 있었고, 부하 생성기는 인도 뭄바이에서 돌았다. 두 도시 사이의 왕복 네트워크 지연이 120~150ms다. 같은 테스트를 런던에서 다시 돌리자 이 효과는 사라졌다.

![뭄바이에서 런던의 서비스 세 개를 재면 막대마다 120~150ms의 왕복 네트워크 지연이 먼저 깔리고, 그 위에 각 서비스의 처리 시간이 얹힌다. 세 막대는 모두 180ms 근처로 비슷해 보인다. 부하 생성기를 런던으로 옮기면 네트워크 구간이 빠지고, 서비스마다 다른 처리 시간이 드러난다.](./systematic-error.svg)

이런 오차를 계통 오차라고 한다. 모든 측정값에 같은 양이 한쪽으로 더해지니 몇 번을 다시 재도 같은 쪽으로 틀린다. 여러 번 재서 평균을 내면 줄어드는 랜덤 오차와는 다르다(2-14).

## 평균 대신 백분위

JVM의 응답 시간은 정규 분포를 따르지 않는다. JIT 컴파일이 끝나고 GC도 없는 경우가 가장 빠른데, 그보다 우연히 더 빠른 호출은 없다. 그래서 분포가 한쪽으로만 길게 늘어진다.

책에 실린 HdrHistogram 출력은 GC 사이의 간격 369개를 모은 것이다. 평균이 2,715.12, 표준편차가 2,875.87, 최댓값이 36,438.02다. 표준편차가 평균보다 크고, 최댓값은 평균의 13배를 넘는다.

그래서 평균 대신 50%, 90%, 99%, 99.9%처럼 로그 간격으로 백분위를 본다. 평균과 표준편차가 왜 안 맞는지는 2-15에 정리했다.

부하 생성기가 느린 요청을 아예 기록하지 못하는 경우도 있다. 응답을 받아야 다음 요청을 보내는 부하 생성기는 서버가 멈춘 동안 요청을 보내지 않는다. 그 사이에 보냈어야 할 요청은 기록에 남지 않는다. 이걸 coordinated omission이라고 부른다(2-18).

## 확인하는 법

네트워크 구간이 깔려 있는지는 응답 시간을 구간별로 쪼개 보면 알 수 있다. `curl`의 `-w` 옵션은 연결이 끝난 시각과 첫 바이트를 받은 시각을 따로 찍는다.

```sh
curl -o /dev/null -s -w 'connect=%{time_connect}s ttfb=%{time_starttransfer}s total=%{time_total}s\n' https://<서비스 주소>/<경로>
```

`time_connect`는 TCP 연결을 맺는 데 걸린 시간이라 대략 왕복 한 번이다. 이 값이 서비스마다 같고, `ttfb`에서 그 몫을 빼면 남는 게 작다면 지연의 대부분은 경로에 있다.

꼬리는 HdrHistogram의 `outputPercentileDistribution`으로 볼 수 있다. 백분위별 값과 함께 평균, 표준편차, 최댓값을 마지막 줄에 찍는다.

## 아직 모르는 것

랜덤 오차를 줄이려면 몇 번을 반복해야 충분한지 모른다. 책은 이 부분에서 Georges 외의 2007년 논문 「Statistically Rigorous Java Performance Evaluation」을 인용하는데, 아직 읽지 않았다.

HdrHistogram에는 기대 간격을 넘긴 측정값에 대해 그 사이 빠진 값을 채워 넣는 `recordValueWithExpectedInterval`이 있다. coordinated omission을 기록 단계에서 보정하는 방법 같은데, 부하 생성기의 송신 시각을 고치는 방법과 어떻게 다른지는 아직 정리하지 못했다.

## 참고자료

- 『Optimizing Cloud Native Java』 2장, 「Types of Performance Tests」, 「Top-Down Performance」, 「Java-Specific Issues」, 「Systematic error」, 「Non-Normal Statistics」, 「Interpretation of Statistics」, 「Cognitive Biases and Performance Testing」
- [curl의 -w 출력 변수](https://curl.se/docs/manpage.html#-w)
- [HdrHistogram 자바 구현](https://github.com/HdrHistogram/HdrHistogram)
- Andy Georges, Dries Buytaert, Lieven Eeckhout, 「Statistically Rigorous Java Performance Evaluation」, OOPSLA 2007
