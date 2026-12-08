---
title: "6장. 메서드는 몇 번째 호출에 컴파일될까"
description: "JIT이 뭐냐는 질문에 '바이트코드로 변환+캐싱', 몇 번이냐는 질문에 '256번 실행하면 Temurin이 캐싱'이라고 답했다. 256은 숫자만 맞았다."
date: 2026-11-16
update: 2026-12-08
tags:
  - 독서
  - JVM
  - JIT
---

JIT 얘기만 나오면 틀렸다. 처음 설명은 이랬다.

> JIT은 자주 쓰는 메서드를 바이트코드로 변환+캐싱

바이트코드는 `javac`가 이미 만들어 놨다. JIT은 그걸 CPU 기계어로 바꿔서 코드 캐시에 둔다.

몇 번 호출되면 컴파일되냐는 질문에는 "256번 실행하면 Temurin이 캐싱". Temurin은 OpenJDK 배포판 이름이고, 컴파일하는 건 HotSpot의 C1과 C2다.

## 256은 어디서 왔나

내 256은 opcode가 1바이트라 256가지라는 데서 끌어온 숫자였다. 그런데 OpenJDK 25 소스대로라면 C1 컴파일 요청이 실제로 256번째 호출에 나간다.

`Tier3InvocationThreshold` 기본값은 200이다. 인터프리터는 이 조건을 매번 보지 않는다. `Tier0InvokeNotifyFreqLog`가 7이라서, 카운터 아래 7비트가 모두 0이 될 때, 그러니까 128번에 한 번만 컴파일 정책을 부른다.

128번째에 보면 128은 200보다 작으니 넘어간다. 다음 알림이 256번째.

![호출 카운터가 0부터 오른다. 128번째 호출에서 컴파일 정책이 카운터를 보지만 128은 200보다 작아 그냥 넘어간다. 256번째 호출에서 다시 보고 200을 넘었으니 C1 컴파일을 요청한다. 그 뒤 C1 코드가 프로파일을 쌓아 C2로 올라간다. JVM이 재시작되면 카운터와 프로파일은 모두 0에서 다시 시작한다.](./invocation-counter.svg)

숫자는 맞았는데 이유가 틀렸다.

## 하루 세 번 호출되면

이 질문에는 "하루에 3번이어도 횟수는 똑같으니 일반 컴파일"이라고 했다.

카운터는 JVM이 뜬 뒤로 쌓인다. 하루 세 번이면 256번째 호출까지 85일이 넘는다. 그 사이 배포로 재시작하면 0부터 다시. 이런 메서드는 계속 인터프리터로 돈다.

`-XX:+PrintCompilation` 출력에서 세 번째 칸의 3을 "루프를 탄 횟수"로 읽은 적도 있다. 그 칸은 실행 수준이고, 3이 C1, 4가 C2다.

컴파일 방식 고르기 문제는 [키워드 학습 3편](/books/keyword-study/03-jit-hardware/)의 6-01, 6-02.

## 참고자료

- 『Optimizing Cloud Native Java』 6장, 「Lifecycle of a Traditional Java Application」, 「HotSpot-Specific Details」, 「Profile-Guided Optimization」, 「Compilers Within HotSpot」, 「Logging JIT Compilation」, 「Simple JIT Tuning」
- [OpenJDK 25 compilationPolicy.cpp](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/compiler/compilationPolicy.cpp)
- [OpenJDK 25 methodCounters.cpp의 알림 마스크](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/oops/methodCounters.cpp)
- [OpenJDK 25 compiler_globals.hpp의 Tier 임계값](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/compiler/compiler_globals.hpp)
- [JEP 515: Ahead-of-Time Method Profiling](https://openjdk.org/jeps/515)
