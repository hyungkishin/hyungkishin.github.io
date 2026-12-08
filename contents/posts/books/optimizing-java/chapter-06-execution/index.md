---
title: "6장. 메서드는 몇 번째 호출에 컴파일될까"
description: "C1 컴파일 임계값은 200번인데, 인터프리터는 128번에 한 번씩만 컴파일 정책에 알린다. 그래서 컴파일 요청은 256번째 호출에 나간다. JIT을 두고 내가 틀렸던 답 네 개와 함께 정리했다."
date: 2026-11-16
update: 2026-12-08
tags:
  - 독서
  - JVM
  - JIT
---

JIT을 처음 설명할 때 나는 이렇게 말했다.

> JIT은 자주 쓰는 메서드를 바이트코드로 변환+캐싱

몇 번 호출되면 컴파일되느냐는 질문에는 "256번 실행하면 Temurin이 캐싱"이라고 답했다. 둘 다 틀렸다. 그런데 기본 설정에서 C1 컴파일 요청이 실제로 나가는 것도 256번째 호출이다.

## 왜 실행해 보고 나서 컴파일할까

바이트코드를 만드는 건 `javac`나 `kotlinc`다. JIT은 이미 있는 바이트코드를 CPU의 기계어로 바꾸고, 그 결과를 코드 캐시에 둔다.

HotSpot은 인터프리터로 돌리면서 어떤 메서드가 자주 쓰이는지 프로파일을 쌓고, 기준을 넘긴 메서드를 컴파일한다. 그럼 컴파일 결과를 저장해 뒀다가 다음 실행에 쓰면 되지 않을까?

책에는 미국 비농업 고용 지표 발표일(NFP) 예가 나온다. 한 달에 한 번 이날 트레이딩 시스템에는 평소에 없는 트래픽이 몰린다. 다른 날 쌓은 프로파일로 컴파일한 코드는 이날의 트래픽에 맞지 않을 수 있다. 그래서 HotSpot은 프로파일을 저장하지 않고 VM이 끝날 때 버린다.

## 200인데 왜 256일까

`-XX:+PrintFlagsFinal`로 보면 `Tier3InvocationThreshold`는 200이다. 메서드를 200번 호출하면 C1 컴파일 대상이 된다. 실행 수준은 0이 인터프리터, 3이 프로파일을 쌓는 C1, 4가 C2다.

OpenJDK 25의 `compilationPolicy.cpp`에서 0에서 3으로 올라가는 조건은 이렇다.

```cpp
return (i >= Tier3InvocationThreshold * scale) ||
       (i >= Tier3MinInvocationThreshold * scale && i + b >= Tier3CompileThreshold * scale);
```

`i`는 호출 횟수, `b`는 루프가 뒤로 돌아간 횟수(back-edge)다. 호출이 200번을 넘거나, 호출이 100번을 넘고 루프 회전까지 합쳐 2,000번을 넘으면 C1으로 간다.

그런데 이 조건을 매 호출마다 보지는 않는다. `methodCounters.cpp`는 인터프리터용 알림 마스크를 이렇게 만든다.

```cpp
_invoke_mask = right_n_bits(CompilerConfig::scaled_freq_log(Tier0InvokeNotifyFreqLog, scale)) << InvocationCounter::count_shift;
```

`Tier0InvokeNotifyFreqLog`의 기본값은 7이다. 카운터의 아래 7비트가 모두 0이 될 때, 즉 128번에 한 번만 정책을 부른다.

128번째 호출에서 보면 카운터는 128이라 200에 못 미친다. 다음 알림은 256번째다. 200을 넘긴 걸 처음 확인하는 게 256번째 호출이다.

![호출 카운터가 0부터 오른다. 128번째 호출에서 컴파일 정책이 카운터를 보지만 128은 200보다 작아 그냥 넘어간다. 256번째 호출에서 다시 보고 200을 넘었으니 C1 컴파일을 요청한다. 그 뒤 C1 코드가 프로파일을 쌓아 C2로 올라간다. JVM이 재시작되면 카운터와 프로파일은 모두 0에서 다시 시작한다.](./invocation-counter.svg)

내가 댔던 256은 바이트코드 opcode가 1바이트라 256가지라는 데서 끌어온 숫자였다. 컴파일 임계값과는 아무 상관이 없다. 컴파일하는 주체도 Temurin이 아니라 HotSpot의 C1과 C2다. Temurin은 OpenJDK를 빌드해 배포하는 배포판 이름이다.

## 확인하는 법

기본 임계값은 플래그로 볼 수 있다.

```sh
java -XX:+PrintFlagsFinal -version | grep -E ' Tier(0InvokeNotifyFreqLog|3InvocationThreshold|3MinInvocationThreshold|3CompileThreshold|4InvocationThreshold|4CompileThreshold|3BackEdgeThreshold|4BackEdgeThreshold) '
```

출력은 플래그 이름순으로 나온다. `compiler_globals.hpp`의 기본값대로라면 알림 주기 7, C1 쪽 임계값 200, 100, 2000, C2 쪽 5000, 15000, back-edge 임계값 60000, 40000이 보여야 한다.

256번째가 맞는지는 호출 횟수를 인수로 받는 프로그램으로 볼 수 있다.

```java
public class Calls {
    static int handle(int x) { return x * 31 + 7; }
    public static void main(String[] args) {
        int n = Integer.parseInt(args[0]);
        int sum = 0;
        for (int i = 0; i < n; i++) sum += handle(i);
        System.out.println(n + " calls, sum=" + sum);
    }
}
```

```sh
java -XX:+PrintCompilation Calls 255 | grep handle
java -XX:+PrintCompilation Calls 256 | grep handle
```

소스대로라면 255번에서는 `Calls::handle`이 나오지 않고, 256번에서 처음 이런 줄이 나와야 한다.

```text
<시각>  <컴파일 번호>       3       Calls::handle (8 bytes)
```

## 나머지 틀린 답

하루에 세 번 호출되는 메서드는 언제 컴파일되느냐는 질문에는 "하루에 3번이어도 횟수는 똑같으니 일반 컴파일"이라고 답했다.

카운터는 JVM이 시작된 뒤로 누적된다. 하루 세 번이면 256번째 호출까지 85일이 넘게 걸린다. 그 전에 배포로 JVM이 재시작되면 카운터는 0부터 다시 센다. 이런 메서드는 계속 인터프리터로 돈다.

`PrintCompilation` 출력의 세 번째 칸을 "루프를 탄 횟수"로 읽은 적도 있다. 그 칸은 실행 수준이다. 위 출력의 3은 C1이라는 뜻이다([키워드 학습 3편](/books/keyword-study/03-jit-hardware/)의 6-01, 6-02).

JIT이 AOT보다 빠를 수 있는 근거는 6-08에 있고, 6장 키워드는 키워드 학습 3편의 6-01부터 6-15까지에 문제로 모아 두었다.

## 아직 모르는 것

HotSpot이 프로파일을 저장하지 않는다고 했는데, `compilationPolicy.cpp`에는 `MethodTrainingData::have_data()`로 시작하는 분기가 있다. 훈련 실행에서 모은 프로파일을 보고 수준을 정하는 길이다. JDK 25의 JEP 515(Ahead-of-Time Method Profiling)인 것 같은데, NFP처럼 훈련 때와 운영 트래픽이 다르면 어떻게 되는지 궁금하다.

3에서 4로 갈 때도 알림 주기가 따로 있다. C1 코드 안의 주기는 `Tier3InvokeNotifyFreqLog`(기본 10, 1,024번)다. 이게 5,000이라는 임계값과 만나면 몇 번째 호출에서 C2 요청이 나가는지는 아직 계산해 보지 못했다.

## 참고자료

- 『Optimizing Cloud Native Java』 6장, 「Lifecycle of a Traditional Java Application」, 「HotSpot-Specific Details」, 「Profile-Guided Optimization」, 「Compilers Within HotSpot」, 「Logging JIT Compilation」, 「Simple JIT Tuning」
- [OpenJDK 25 compilationPolicy.cpp](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/compiler/compilationPolicy.cpp)
- [OpenJDK 25 methodCounters.cpp의 알림 마스크](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/oops/methodCounters.cpp)
- [OpenJDK 25 compiler_globals.hpp의 Tier 임계값](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/compiler/compiler_globals.hpp)
- [JEP 515: Ahead-of-Time Method Profiling](https://openjdk.org/jeps/515)
