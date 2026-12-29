---
title: "ALU는 어떤 연산을 할까"
description: "sum & 0xFF로 하위 8비트를 남기고 왼쪽으로 두 칸 민다. 바이트코드로는 iand와 ishl인데 arm64에는 둘을 한 번에 할 수 있는 UBFIZ가 있다."
date: 2026-12-08
update: 2026-12-08
tags:
  - JVM
  - 하드웨어
  - JIT
---

`sum & 0xFF`로 하위 8비트만 남긴 뒤 `<< 2`로 두 칸 민다. `javap`로 보면 `iand` 따로 `ishl` 따로인데, arm64에는 이 두 가지를 한 번에 하는 `UBFIZ`라는 명령이 있다.

『Optimizing Cloud Native Java』 7장에 나오는 ALU는 CPU 안에서 정수의 덧셈과 뺄셈 같은 산술 연산, AND와 OR 같은 논리 연산을 한다. 비트를 미는 시프트도 하고 두 값을 비교하기도 한다. `&`하고 `<<`에 덧셈 하나, `if` 하나만 보태면 네 가지를 다 써 볼 수 있겠다.

## 자바 한 줄은 먼저 바이트코드가 된다

```java
static int mix(int a, int b) {
    int sum = a + b;           // 산술
    int masked = sum & 0xFF;   // 논리
    int shifted = masked << 2; // 시프트
    if (shifted > b) {         // 비교
        return shifted;
    }
    return b;
}
```

`javac`는 이 메서드를 JVM 명령으로 바꾼다. JVM 명세 6장의 명령 정의대로라면 연산 하나에 명령 하나씩 대응한다. 두 `int`를 더하는 `iadd`, 비트 AND인 `iand`, 왼쪽 시프트 `ishl`, 그리고 `if (shifted > b)`는 조건을 뒤집어 "작거나 같으면 건너뛴다"는 `if_icmple`이 된다. `javap -c`로 클래스 파일을 열면 아래 같은 줄이 보여야 한다.

```text
   2: iadd
   ...
   8: iand
   ...
  12: ishl
   ...
  18: if_icmple     24
```

여기까지는 아직 JVM이라는 가상의 기계를 위한 명령이다. JVM 명세의 `iadd`는 피연산자 스택에서 값 두 개를 꺼내 더한 값을 다시 올린다고 정의된다. 실제 CPU에는 피연산자 스택이 없다. CPU의 ALU가 받는 건 레지스터를 다루는 기계어다.

## 기계어에서는 한 줄이 꼭 한 명령이 되지 않는다

인터프리터는 바이트코드를 하나씩 읽어 그때그때 기계어를 실행한다. 자주 불리는 메서드는 JIT이 통째로 기계어로 컴파일한다. 그때 C2는 바이트코드를 한 줄씩 옮기지 않고, 메서드 전체를 보고 CPU에 맞는 명령을 고른다.

arm64에서 위 메서드에 대응할 수 있는 명령을 Arm의 A64 명령어 정의에서 찾아 짝지으면 이렇다.

| 자바 | 바이트코드 | arm64에서 대응할 수 있는 명령 | ALU 연산 |
| --- | --- | --- | --- |
| `a + b` | `iadd` | `ADD` | 산술 |
| `& 0xFF`, `<< 2` | `iand`, `ishl` | `UBFIZ` 하나 | 논리와 시프트 |
| `shifted > b` | `if_icmple` | `CMP` | 비교 |
| `if`의 두 갈래 | `ireturn` 두 개 | `B.cond` 분기 또는 `CSEL` | 비교 결과 쓰기 |

![자바의 a + b는 iadd를 거쳐 ADD로, sum & 0xFF와 masked << 2는 iand와 ishl을 거쳐 UBFIZ 한 명령으로, shifted > b는 if_icmple을 거쳐 CMP로 이어진다. 각각 ALU의 산술, 논리와 시프트, 비교 연산을 쓴다. arm64 칸은 대응할 수 있는 명령의 예이고 실제로 어떤 명령이 나올지는 JIT이 정한다.](./java-to-alu.svg)

`UBFIZ`(Unsigned Bitfield Insert in Zeros)는 원본 값의 하위 몇 비트를 떼어 내서, 나머지를 0으로 채운 결과의 지정한 위치에 넣는다. 하위 8비트를 떼어 2비트 왼쪽에 놓으면 `(sum & 0xFF) << 2`와 같은 값이 된다. 바이트코드 두 줄이 명령 하나가 될 수 있다는 뜻이다.

`CMP`도 흥미롭다. A64 정의에서 `CMP`는 결과를 버리는 뺄셈(`SUBS`)의 별칭이다. 두 값을 빼고 그 결과로 조건 플래그만 남긴다. 비교가 ALU의 뺄셈을 빌려 쓰는 셈이다. 남은 플래그는 다음 명령이 읽는다. 플래그를 보고 점프하면 `B.cond`이고, 플래그를 보고 두 레지스터 중 하나를 고르면 `CSEL`(Conditional Select)이다.

`CSEL`은 점프가 없다. 점프가 없으면 분기 예측이 틀릴 일도 없다. 분기 예측이 틀리면 파이프라인에 미리 넣어 둔 명령을 버리고 다시 채워야 한다는 걸 떠올리면, 결과를 고르기만 하면 되는 `if`는 `CSEL`이 유리해 보인다. 그런데 C2가 언제 분기를 남기고 언제 `CSEL` 같은 조건부 선택으로 바꾸는지는 확인하지 못했다. 관련 있어 보이는 플래그는 있다.

```bash
java -XX:+PrintFlagsFinal -version | grep -i -E "ConditionalMove|CMove"
```

`ConditionalMoveLimit`과 `UseCMoveUnconditionally`가 나온다. 이름만 보면 조건부 이동을 얼마나, 언제 쓸지 정하는 값이다. 이 값들이 어떤 조건에서 어떻게 쓰이는지는 C2 소스를 읽어야 알 수 있는데, 거기까지는 가지 못했다. C2가 실행 중에 모은 프로파일, 그러니까 메서드마다 쌓인 분기별 실행 횟수를 보고 코드를 고른다는 건 알고 있다. 그러니 같은 메서드라도 들어오는 값의 분포가 다르면 다른 기계어가 나올 수 있다는 짐작까지만 해 둔다.

## 그 기계어를 보려면 무엇이 필요할까

위 표의 arm64 칸은 명령어 정의를 보고 내가 짝지은 것이다. JIT이 실제로 무엇을 만들었는지는 JVM에게 출력하게 해야 안다.

```bash
java -XX:+UnlockDiagnosticVMOptions -XX:+PrintAssembly Mix
```

`PrintAssembly`는 진단용 플래그라서 `-XX:+UnlockDiagnosticVMOptions`를 먼저 줘야 한다. 순서도 지켜야 한다. 잠금 해제 플래그가 뒤에 오면 JVM이 뜨지 않는다.

플래그를 제대로 줘도 사람이 읽을 어셈블리가 나오려면 hsdis라는 디스어셈블러 라이브러리가 있어야 한다. OpenJDK 소스의 `src/utils/hsdis/README.md`는 hsdis가 HotSpot과 따로 빌드된다고 하고, 빌드 백엔드로 Capstone, LLVM, GNU binutils 셋 중 하나를 고르게 한다. JDK 소스를 configure할 때 `--with-hsdis=capstone`처럼 백엔드를 정하고 `make build-hsdis`와 `make install-hsdis`로 만든다. 배포판 JDK를 받아 쓰는 사람이라면 이 라이브러리를 따로 구해 JVM이 찾는 경로에 둬야 한다는 뜻이다.

hsdis가 없으면 JVM은 라이브러리를 불러오지 못했다는 경고를 찍고, 기계어를 16진수로만 출력한다. 이 16진수를 다른 역어셈블러(macOS라면 Xcode 명령줄 도구의 `llvm-objdump`)로 풀 수도 있다. 그때는 바이트 순서를 조심한다. A64 명령은 메모리에 리틀엔디언으로 놓이니, 출력이 메모리 순서대로 바이트를 묶어 찍었다면 4바이트를 뒤집어야 올바른 명령 워드가 된다. 뒤집지 않고 넣으면 엉뚱한 명령이나 알 수 없는 명령으로 풀린다.

전체 출력이 너무 많으면 메서드 하나만 고른다.

```bash
java -XX:+UnlockDiagnosticVMOptions -XX:CompileCommand=print,Mix::mix Mix
```

이때 메서드가 충분히 불려 C2까지 컴파일됐는지도 본다. 호출이 적으면 C1 결과만 찍히는데, C1 코드는 다음 단계 컴파일을 위해 호출과 분기 횟수를 세는 코드가 섞여 있어서 ALU 명령을 찾기가 어렵다. `-XX:+PrintCompilation` 출력에서 tier가 4인 줄이 있어야 C2 결과다.

## CAS의 compare도 ALU일까

`AtomicInteger.compareAndSet`의 compare는 비교다. 그렇다고 CAS가 ALU만으로 끝나지는 않는다. 메모리에 있는 값을 다른 코어가 끼어들지 못하게 읽고 비교하고 바꾸는 원자 명령이라서, 캐시 일관성 장치까지 함께 움직인다. ALU는 그중 값을 비교하는 부분을 맡는다고 이해하고 있다. 원자 명령이 내부에서 어떻게 나뉘는지는 CPU 설계 문서의 영역이라 여기서 멈춘다.

## 운영에서 ALU를 신경 쓸 일이 있을까

거의 없다. 덧셈 하나, 시프트 하나는 CPU에서 가장 싼 일에 속한다. 서비스의 응답 시간은 대부분 메모리를 기다리거나 I/O를 기다리는 데서 나오지, ALU가 바빠서 늦어지지 않는다. 비트 연산으로 바꿔 쓰는 식의 손 최적화보다 코드 가독성을 먼저 본다. 위 표처럼 명령을 고르는 일은 JIT이 한다.

예외는 같은 계산을 쉬지 않고 수억 번 도는 뜨거운 루프다. 압축, 해시, 이미지 처리 같은 코드다. 이런 루프에서 결과가 매번 바뀌는 `if`가 있다면 분기 예측 실패가 쌓일 수 있다. 그때 처음 할 일은 코드를 비틀어 분기를 없애는 게 아니라, JIT이 실제로 무엇을 만들었는지 보는 것이다. 위의 `PrintAssembly`나 JMH의 `perfasm` 프로파일러가 그 도구다. 둘 다 디스어셈블러가 필요하니 hsdis를 갖추는 비용부터 치러야 한다.

그리고 C2가 프로파일을 보고 코드를 고른다면, 벤치마크 입력도 운영에서 들어오는 값과 비슷하게 넣어야 한다. 테스트 데이터의 분기 비율이 운영과 다르면 운영과 다른 기계어를 재는 셈이 된다.

C2가 분기 대신 조건부 선택을 고르는 조건은 소스를 읽어 다시 정리하려고 남겨 둔다.
