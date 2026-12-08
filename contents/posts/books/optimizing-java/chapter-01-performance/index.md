---
title: "1장. 성능을 무엇으로 말할까"
description: "스레드 10개가 요청 하나를 20ms에 끝내면 초당 500건이 끝이다. 대기열을 100칸에서 1,000칸으로 늘리면 처리량이 늘 줄 알았는데, 늘어난 건 기다리는 시간이었다."
date: 2026-11-04
update: 2026-12-08
tags:
  - 독서
  - JVM
  - 성능
---

스레드 10개가 요청 하나를 20ms에 끝낸다. 그러면 1초에 끝낼 수 있는 요청은 10 ÷ 0.02 = 500건이다.

여기서 대기열을 100칸에서 1,000칸으로 늘리면 어떻게 될까? 나는 처리량이 늘어난다고 생각했다. 줄 설 자리가 많으면 더 많이 받고, 그만큼 더 많이 처리할 것 같았다.

『Optimizing Cloud Native Java』는 『Optimizing Java』(번역서 『자바 최적화』)의 2판이다. 1장을 읽고 이 문제를 다시 풀어 봤다.

## 지표 일곱 개

성능을 말할 때 쓰는 지표는 처리량, 지연, 용량, 사용률, 효율, 확장성, 저하 일곱 개다. 처음에는 이 이름을 힌트 없이 다 대지 못했다. 정의는 힌트를 받은 뒤에 일곱 개 다 맞혔다.

스레드 10개짜리 서버에 대 보니 조금 나았다. 처리량은 초당 500건이 상한이고, 한가할 때 지연은 20ms다. 사용률은 스레드 10개가 얼마나 바쁜지다.

내가 헷갈린 건 용량이었다. 용량은 시스템 안에서 동시에 진행 중일 수 있는 작업 수다. 대기열 1,000칸을 붙이면 서버 안에 머물 수 있는 요청은 1,010건이 된다. 그래도 동시에 처리되는 건 10건이다. 책에는 파이프 앞에 큰 저수지를 두면 용량은 늘어도 처리량은 늘지 않는다는 비유가 나온다.

나머지 지표는 [키워드 학습 1편](/books/keyword-study/01-performance/)의 1-01부터 1-12까지에 문제로 정리했다. 확장성과 저하가 어떻게 다른지는 1-08이다.

## 대기열을 늘리면

초당 600건이 들어온다고 해 보자. 처리는 500건이 끝이니 매초 100건이 남아 대기열로 간다.

대기열이 100칸이면 1초 만에 찬다. 그다음부터 남는 요청은 들어오자마자 거절된다. 맨 끝에 선 요청은 100 ÷ 500 = 0.2초를 기다린다.

1,000칸이면 차는 데 10초가 걸리고, 그동안은 거절이 없다. 대신 꽉 찬 뒤에 맨 끝에 선 요청은 1,000 ÷ 500 = 2초를 기다린다.

![스레드 10개가 20ms마다 하나씩 끝내 초당 500건을 처리한다. 초당 600건이 들어오면 매초 100건이 대기열에 남는다. 대기열 100칸은 1초 만에 차서 그 뒤로는 거절하고, 1,000칸은 10초 동안 받아 주지만 끝에 선 요청은 2초를 기다린다. 두 경우 모두 처리량은 초당 500건이다.](./queue-capacity.svg)

부하를 계속 올리면 처리량은 어느 지점에서 멈추고 지연이 꺾여 올라간다. 이 지점을 성능 엘보라고 부른다. 이 서버라면 스레드 10개가 다 차는 순간이다(1-09).

## 확인하는 법

이 계산은 스레드 수와 대기열 길이를 따로 정할 수 있는 `ThreadPoolExecutor`로 확인할 수 있다. 요청은 앞 요청의 응답과 상관없이 정해진 간격으로 넣는다. 응답을 기다렸다가 보내면 서버가 느려질수록 보내는 속도도 같이 느려져서 대기열이 쌓이지 않는다. 2장의 coordinated omission과 같은 문제다.

```java
var pool = new ThreadPoolExecutor(10, 10, 0, TimeUnit.MILLISECONDS,
        new ArrayBlockingQueue<>(queueCapacity),   // 100 또는 1000
        new ThreadPoolExecutor.AbortPolicy());     // 대기열이 차면 거절

long start = System.nanoTime();
for (int i = 0; i < rate * seconds; i++) {
    long intended = start + i * (1_000_000_000L / rate);  // 보냈어야 할 시각
    while (System.nanoTime() < intended) Thread.onSpinWait();
    pool.execute(() -> {
        sleepQuietly(20);                                  // 일 하나에 20ms
        record(System.nanoTime() - intended);              // 지연은 보냈어야 할 시각부터
    });
}
```

`rate`를 600으로 두고 `queueCapacity`만 100과 1,000으로 바꾸면, 계산대로라면 초당 완료 건수는 둘 다 500 근처에 붙는다. 1,000칸 쪽은 거절이 줄어드는 대신 지연의 꼬리가 길어져야 한다.

500보다 낮게 나올 수도 있다. `Thread.sleep`의 Javadoc에 따르면 잠드는 시간은 시스템 타이머와 스케줄러의 정밀도에 따른다. 20ms를 요청해도 더 오래 자면 상한도 그만큼 내려간다.

## 처음 틀리게 이해했던 것

톰캣의 `threads.max`와 `accept-count`로 같은 문제를 풀었을 때 내 답은 이랬다.

> accept-count 100→1000으로 늘리면 응답수가 늘어나요, 동시에 할 처리 수는 고정되어 있기 때문

다시 읽으면 앞뒤가 안 맞는다. 동시에 처리할 수 있는 수가 고정되어 있다는 게 바로 응답 수가 늘지 않는 이유다. 대기열을 일하는 스레드처럼 봤던 것 같다.

고친 답은 이렇다. `accept-count`를 늘리면 처리량은 그대로고, 대기열에서 기다리는 시간이 늘어난다.

같은 계산을 Hikari 커넥션 풀로 다시 푸는 문제가 1-03이다.

## 아직 모르는 것

엘보를 사용률 몇 퍼센트에서 잡아야 하는지는 책에 숫자가 없다. 스레드 풀처럼 칸이 정해진 자원이면 10칸이 다 차는 순간이라고 말할 수 있다. CPU나 디스크처럼 칸이 보이지 않는 자원에서는 어디부터 대기가 붙는지 아직 설명하지 못한다.

부하를 올렸는데 지연이 오히려 줄어드는 경우도 있다고 한다. 부하가 낮을 때 인터프리터로 돌던 메서드가 부하가 오르면서 JIT 컴파일되는 경우다. 실제 서비스에서 이 효과가 얼마나 큰지는 모른다.

## 참고자료

- 『Optimizing Cloud Native Java』 1장, 「Java Performance the Wrong Way」, 「Performance as an Experimental Science」, 「A Taxonomy for Performance」, 「Reading Performance Graphs」
- [Thread.sleep(long) Javadoc, Java SE 25](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/Thread.html#sleep(long))
- [ThreadPoolExecutor Javadoc, Java SE 25](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/concurrent/ThreadPoolExecutor.html)
- [OpenJDK 25의 인라이닝 한도 MaxInlineSize, FreqInlineSize](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/opto/c2_globals.hpp)
