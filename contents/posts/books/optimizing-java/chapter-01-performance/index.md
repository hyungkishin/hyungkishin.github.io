---
title: "1장. 성능을 무엇으로 말할까"
description: "톰캣 accept-count를 100에서 1,000으로 늘리면 응답 수가 늘어난다고 답했다. 근거로 댄 말이 반대 결론의 근거였다."
date: 2026-11-04
update: 2026-12-08
tags:
  - 독서
  - JVM
  - 성능
---

톰캣 설정 문제를 풀다가 이렇게 답했다.

> accept-count 100→1000으로 늘리면 응답수가 늘어나요, 동시에 할 처리 수는 고정되어 있기 때문

거기에 "일손을 늘리면 CPU 자원이 녹죠"까지 붙였다.

다시 읽으면 앞뒤가 거꾸로다. 동시에 처리하는 수가 고정이라는 건, 응답 수가 안 늘어나는 이유다.
`accept-count`는 스레드가 다 바쁠 때 줄 서는 자리인데, 나는 그걸 일손으로 봤다.

## 숫자로 다시

스레드 10개가 요청 하나를 20ms에 끝내면 1초에 500건이 끝이다.
초당 600건이 들어오면 매초 100건이 줄에 남는다.

줄이 100칸이면 1초 만에 차고, 그다음부터는 거절. 1,000칸이면 10초 동안은 다 받아 준다. 대신 꽉 찬 뒤 맨 끝에 선 요청은 1,000 ÷ 500 = 2초를 기다린다.

![스레드 10개가 20ms마다 하나씩 끝내 초당 500건을 처리한다. 초당 600건이 들어오면 매초 100건이 대기열에 남는다. 대기열 100칸은 1초 만에 차서 그 뒤로는 거절하고, 1,000칸은 10초 동안 받아 주지만 끝에 선 요청은 2초를 기다린다. 두 경우 모두 처리량은 초당 500건이다.](./queue-capacity.svg)

처리량은 둘 다 초당 500건이다. 늘어난 건 기다리는 시간. 얻는 건 거절이 줄어드는 것 하나다.

1장의 용량(capacity)이 "동시에 진행 중일 수 있는 작업 수"라서 줄 선 요청도 거기 넣어 버렸던 것 같다. 줄에 선 요청은 진행 중이 아니라 기다리는 중이다.

( 같은 날 DB 문제에서 또 그랬다. 서버를 늘려도 DB는 1대라 그 구간이 안 줄어든다는 한 줄을 쓰면서, 끝을 "서버 수로 줄여버린다"로 썼다.. )

지표 일곱 개와 대기열 문제는 [키워드 학습 1편](/books/keyword-study/01-performance/)에 모아 뒀다.

## 참고자료

- 『Optimizing Cloud Native Java』 1장, 「Java Performance the Wrong Way」, 「Performance as an Experimental Science」, 「A Taxonomy for Performance」, 「Reading Performance Graphs」
- [Thread.sleep(long) Javadoc, Java SE 25](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/Thread.html#sleep(long))
- [ThreadPoolExecutor Javadoc, Java SE 25](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/concurrent/ThreadPoolExecutor.html)
- [OpenJDK 25의 인라이닝 한도 MaxInlineSize, FreqInlineSize](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/opto/c2_globals.hpp)
