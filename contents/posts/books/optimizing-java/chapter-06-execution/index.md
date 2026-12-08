---
title: "6장. 메서드는 몇 번째 호출에 컴파일될까"
description: "C1 컴파일 임계값은 200번인데, 인터프리터는 호출 128번마다 한 번씩만 컴파일 정책에 알린다. 그러면 200을 넘긴 걸 처음 확인하는 건 256번째 호출이다. 『Optimizing Cloud Native Java』 6장의 프로파일 기반 최적화를 OpenJDK 25 소스의 카운터와 함께 읽었다."
date: 2026-11-16
update: 2026-12-08
tags:
  - 독서
  - JVM
  - JIT
---

`-XX:+PrintFlagsFinal`로 보면 `Tier3InvocationThreshold`는 200이다. 메서드를 200번 호출하면 C1 컴파일 대상이 된다는 뜻이다. 그런데 같은 출력에 `Tier0InvokeNotifyFreqLog = 7`이라는 줄이 있다. 인터프리터가 컴파일 정책에 "이 메서드 또 불렸다"고 알리는 주기가 2⁷, 즉 128번에 한 번이라는 뜻이다.

128번째 호출에서 정책이 카운터를 보면 128이라 200에 못 미친다. 다음 알림은 256번째다. 200을 넘긴 걸 처음 확인하는 건 200번째가 아니라 256번째 호출이다.

『Optimizing Cloud Native Java』 6장은 이 숫자들이 어디서 왔는지보다 왜 런타임에 컴파일을 하는지를 더 길게 설명한다. 자주 쓰는 코드를 미리 기계어로 만들어 두면 되지 않을까? 책은 이 질문에 꽤 단호하게 답한다.

## 왜 실행해 보고 나서 컴파일할까

JVM 명세는 바이트코드의 실행을 인터프리터 기준으로 정의한다. 인터프리터는 기계어를 바로 실행하는 환경보다 느리다. 그래서 운영급 JVM은 실행 중에 어떤 메서드가 자주 도는지 지켜보다가, 기준을 넘긴 메서드를 기계어로 컴파일한다. 3장에서 소개한 JIT 컴파일이다.

책은 이 과정을 **프로파일 기반 최적화**(PGO)라고 부른다. 실행하면서 어느 부분이 자주 쓰이는지 프로파일을 쌓고, 그 정보로 어디를 최적화할지 정한다. 컴파일에도 CPU와 메모리가 들기 때문에 JIT은 아껴서 한다. 6장의 메모 하나가 이 비용을 짚는다. JIT은 실행 중인 프로그램과 VM 자원을 나눠 쓰니, 프로파일링과 최적화에 드는 비용을 프로세스 수명 동안 얻을 이득과 맞춰 봐야 한다.

`javac`가 바이트코드를 만들 때 거의 최적화하지 않는 것도 같은 이유다. 책은 요즘 `javac`가 일부러 "dumb bytecode"를 만든다고 쓴다. 최적화는 런타임 정보를 가진 JIT 컴파일러의 몫이고, `javac`는 JIT이 이해하기 쉬운 형태로 프로그램을 넘기면 된다.

그럼 컴파일 결과를 디스크에 저장해 두고 다음 실행에 쓰면 안 될까? 책의 답은 미국 비농업 고용 지표 발표일(NFP)이다. 한 달에 한 번 이날 트레이딩 시스템에는 평소에 없는 트래픽이 몰린다. 다른 날의 프로파일로 만든 최적화를 이날 쓰면 그날 새로 쌓은 프로파일로 만든 것보다 덜 맞는다. 그래서 HotSpot은 애플리케이션 코드의 프로파일을 저장하지 않고, VM이 끝날 때 버린다. 다음 실행에서는 처음부터 다시 쌓는다.

이 대목이 6장의 태도다. 실행 중의 코드는 실행해 보기 전에는 모른다. 1장에서 옛 성능 팁이 해가 된 이유, 3장에서 JIT이 만든 코드가 소스와 전혀 다르게 생길 수 있다고 한 이유가 모두 여기로 모인다.

## 카운터는 무엇을 세나

책은 C1과 C2 두 컴파일러가 모두 호출 횟수를 기준으로 삼는다고 설명한다. 카운터가 임계값에 닿으면 VM이 알림을 받고 컴파일 큐에 넣을지 판단한다. 지금 기본인 tiered compilation에서는 실행 수준이 다섯 단계로 나뉜다. 0은 인터프리터, 1부터 3은 C1(3은 프로파일을 모두 쌓는 C1), 4는 C2다. 보통은 0에서 3으로, 3에서 4로 올라간다.

OpenJDK 25의 `compilationPolicy.cpp`에서 0에서 3으로 올라가는 조건은 두 갈래다.

```cpp
return (i >= Tier3InvocationThreshold * scale) ||
       (i >= Tier3MinInvocationThreshold * scale && i + b >= Tier3CompileThreshold * scale);
```

`i`는 호출 횟수, `b`는 루프가 뒤로 돌아간 횟수(back-edge)다. 기본값을 넣으면 호출이 200번을 넘거나, 호출이 100번을 넘고 호출과 루프 회전을 합쳐 2,000번을 넘으면 C1으로 간다. 3에서 4로 갈 때는 같은 식에 5,000, 600, 15,000이 들어간다. `scale`은 컴파일 큐가 밀려 있으면 1보다 커져서 임계값을 뒤로 미룬다.

이 판단이 언제 실행되는지가 맨 위의 256이다. `methodCounters.cpp`는 인터프리터용 알림 마스크를 이렇게 만든다.

```cpp
_invoke_mask = right_n_bits(CompilerConfig::scaled_freq_log(Tier0InvokeNotifyFreqLog, scale)) << InvocationCounter::count_shift;
```

카운터의 아래 7비트가 모두 0이 될 때, 즉 128번에 한 번만 정책을 부른다. 호출마다 정책을 부르면 그 자체가 비용이라서다. 그 사이에 200을 넘겨도 다음 알림까지는 인터프리터로 돈다.

![호출 카운터가 0부터 오른다. 128번째 호출에서 컴파일 정책이 카운터를 보지만 128은 200보다 작아 그냥 넘어간다. 256번째 호출에서 다시 보고 200을 넘었으니 C1 컴파일을 요청한다. 그 뒤 C1 코드가 프로파일을 쌓아 C2로 올라간다. JVM이 재시작되면 카운터와 프로파일은 모두 0에서 다시 시작한다.](./invocation-counter.svg)

## 확인하는 법

기본 임계값은 플래그로 본다.

```sh
java -XX:+PrintFlagsFinal -version | grep -E ' Tier(0InvokeNotifyFreqLog|3InvocationThreshold|3MinInvocationThreshold|3CompileThreshold|4InvocationThreshold|4CompileThreshold|3BackEdgeThreshold|4BackEdgeThreshold) '
```

`compiler_globals.hpp`에 적힌 기본값대로라면 순서대로 7, 200, 100, 2000, 5000, 15000, 60000, 40000이 나와야 한다.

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

소스대로라면 255번 호출에서는 `Calls::handle`이 나오지 않고, 256번에서 처음으로 이런 줄이 나와야 한다.

```text
<시각>  <컴파일 번호>       3       Calls::handle (8 bytes)
```

세 번째 칸의 3이 실행 수준이다. 반복 횟수에 따라 같은 메서드에 4가 붙은 줄이 이어지고, 앞의 3 버전 옆에 `made not entrant`가 찍힐 수 있다. C2 버전이 생겨 C1 버전을 더 쓰지 않는다는 표시다. 루프 안에서 컴파일된 경우(OSR)에는 번호 옆에 `%`가, 메서드 이름 뒤에 `@ <바이트코드 위치>`가 붙는다.

알림 주기를 바꾸면 경계도 움직여야 한다. `-XX:Tier0InvokeNotifyFreqLog=0`으로 매 호출마다 알리게 하면 200번째에서 컴파일 요청이 나가야 한다.

## 처음 틀리게 이해했던 것

JIT을 처음 설명할 때 나는 이렇게 말했다.

> JIT은 자주 쓰는 메서드를 바이트코드로 변환+캐싱

바이트코드를 만드는 건 `javac`나 `kotlinc`다. JIT은 이미 있는 바이트코드를 CPU의 기계어로 바꾸고, 그 결과를 코드 캐시에 둔다.

임계값을 물었을 때는 "256번 실행하면 Temurin이 캐싱"이라고 답했다. 이 답에는 틀린 곳이 둘 있다. 컴파일하는 주체는 Temurin이 아니라 HotSpot의 C1과 C2다. Temurin은 OpenJDK를 빌드해 배포하는 배포판 이름이다. 256이라는 숫자는 바이트코드 opcode가 1바이트라 256가지라는 데서 끌어왔는데, 이건 컴파일 임계값과 아무 상관이 없다. 위에서 본 것처럼 기본 설정에서 C1 컴파일 요청이 실제로 256번째 호출에 나간다는 건 우연이다. 이유가 다르다. 200이라는 임계값과 128번마다 오는 알림이 만든 숫자다.

하루에 세 번 호출되는 메서드는 언제 컴파일되느냐는 질문에는 "하루에 3번이어도 횟수는 똑같으니 일반 컴파일"이라고 답했다. 카운터는 JVM이 시작된 뒤로 누적된다. 하루 세 번이면 256번째 호출까지 85일이 넘게 걸린다. 그 전에 배포로 JVM이 재시작되면 카운터는 0부터 다시 센다. 책이 말한 대로 HotSpot은 VM이 끝날 때 프로파일을 버리기 때문이다. 이런 메서드는 계속 인터프리터로 돈다.

`PrintCompilation` 출력의 세 번째 칸을 "루프를 탄 횟수"로 읽은 적도 있다. 그 칸은 실행 수준이고, 3은 프로파일을 쌓는 C1, 4는 C2다.

이 장의 키워드를 문제로 다시 풀어 보려면 [키워드 학습 3편](/books/keyword-study/03-jit-hardware/)의 6장 문제로 간다.

## 아직 모르는 것

책은 HotSpot이 프로파일을 저장하지 않는다고 쓰지만, `compilationPolicy.cpp`에는 `MethodTrainingData::have_data()`로 시작하는 분기가 있다. 훈련 실행에서 모은 프로파일이 있으면 그걸 보고 수준을 정하는 길이다. JDK 25에 들어간 JEP 515(Ahead-of-Time Method Profiling)가 이 기능인 것 같은데, 책의 NFP 사례와 어떻게 맞물리는지는 아직 정리하지 못했다. 훈련 실행의 프로파일이 운영 트래픽과 다를 때 어떻게 되는지가 궁금하다.

3에서 4로 올라가는 판단도 정책이 부르는 주기가 따로 있다. C1 코드 안의 알림 주기는 `Tier3InvokeNotifyFreqLog`(기본 10, 1,024번)인데, 이 주기가 5,000이라는 임계값과 만나면 몇 번째 호출에서 C2 요청이 나가는지 아직 계산해 보지 못했다.

## 참고자료

- 『Optimizing Cloud Native Java』 6장, 「Lifecycle of a Traditional Java Application」, 「HotSpot-Specific Details」, 「Profile-Guided Optimization」, 「Compilers Within HotSpot」, 「Logging JIT Compilation」, 「Simple JIT Tuning」
- [OpenJDK 25 compilationPolicy.cpp](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/compiler/compilationPolicy.cpp)
- [OpenJDK 25 methodCounters.cpp의 알림 마스크](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/oops/methodCounters.cpp)
- [OpenJDK 25 compiler_globals.hpp의 Tier 임계값](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/compiler/compiler_globals.hpp)
- [JEP 515: Ahead-of-Time Method Profiling](https://openjdk.org/jeps/515)
