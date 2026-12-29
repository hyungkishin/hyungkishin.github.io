---
title: "자바의 if문이 맥에서 csel이 되기까지"
description: "ALU가 하는 일을 보려고 덧셈에 AND와 시프트, 비교를 붙였다. 크면 리턴하라고 썼는데 javap에는 작거나 같을 때 건너뛰는 명령이 나왔다."
date: 2026-12-08
update: 2026-12-08
tags:
  - JVM
  - 하드웨어
  - JIT
---

`mix(256, 1)`하고 `mix(253, 4)`는 둘 다 4가 나온다. 하나는 `return shifted;`에서 나오고 하나는 맨 밑에 있는 `return b;`까지 간다.

```java
static int mix(int a, int b) {
    int sum = a + b;
    int masked = sum & 0xFF;
    int shifted = masked << 2;
    if (shifted > b) {
        return shifted;
    }
    return b;
}
```

둘 다 합이 257이다. 16진수로 쓰면 `0x101`. 여기에 `0xFF`를 대고 AND를 하면 앞에 있는 1이 떨어져 나가고 맨 뒤에 있는 1만 남는다. 그걸 왼쪽으로 두 칸 밀었으니 `shifted`가 4다. 처음엔 4가 1보다 크니까 그대로 리턴하고, 두 번째는 4가 4보다 크진 않으니 밑으로 내려가서 또 4를 리턴한다.

『Optimizing Cloud Native Java』 7장에서 CPU 안에 있는 ALU(Arithmetic Logic Unit)가 하는 일을 읽고 덧셈, 비트 연산, 시프트하고 비교를 한 메서드에다 써 봤다. `Mix` 클래스 안에 넣고 `javac Mix.java`, `javap -c Mix`로 열었다.

```text
   2: iadd
   ...
   8: iand
   9: istore_3
  10: iload_3
  11: iconst_2
  12: ishl
   ...
  18: if_icmple     24
  21: iload         4
  23: ireturn
  24: iload_1
  25: ireturn
```

`iadd`, `iand`, `ishl`까지는 순서대로 잘 나왔다. 그다음에 `le`면 less than or equal인데 나는 크다고 썼다.

24번이 어디냐면 `iload_1`, 두 번째 인수로 받은 `b`를 꺼내는 데다. 작거나 같으면 여기로 가라고 해 놔야 큰 것만 21번으로 내려간다. `mix(253, 4)`가 딱 저 24번으로 건너뛰는 경우다. ( 21번 `iload` 옆에 4는 또 값이 4라는 얘기가 아니고 `shifted`를 넣어 둔 지역 변수 번호다. )

## iand하고 ishl 사이

JVM 명세대로 `iand`를 하면 피연산자 스택에서 257하고 255를 꺼내 AND 한 값 1을 올린다. `istore_3`로 그걸 `masked`에 넣었다가 바로 다음 줄 `iload_3`에서 도로 꺼낸다. 그 뒤에 2를 올리고 `ishl`을 한다.

자바에선 중간에 `masked`라고 이름까지 붙여 놨는데 정작 저 1을 갖다 쓰는 데는 한 군데밖에 없다. 앞뒤를 붙여 쓰면 `(sum & 0xFF) << 2`다. arm64 명령 중에 하위 몇 비트를 어디서부터 집어넣을지 한꺼번에 주는 `UBFIZ`가 있다. 나머지는 다 0으로 채워 준다.

![자바 식과 바이트코드, arm64에서 쓸 수 있는 명령을 나란히 놓았다. iand와 ishl 두 줄에 UBFIZ 하나가 걸쳐 있다.](./java-to-alu.svg)

그림 오른쪽은 명령어 뜻을 보고 짝지은 거다. 인터프리터가 바이트코드를 하나씩 읽어 실행할 때하고, HotSpot의 JIT 컴파일러가 `mix`를 기계어로 만들어 놨을 때하고는 사정이 다르다. C2까지 가서 뭘 골랐는지 보려고 `Mix` 안에 `main`을 넣었다.

```java
public static void main(
    String[] args) {
  System.out.println(mix(256, 1));
  System.out.println(mix(253, 4));
  long total = 0;
  for (int i = 0;
       i < 2_000_000; i++)
    total += mix(i, i % 1000);
  System.out.println(total);
}
```

`-XX:+PrintAssembly`를 주면 다른 메서드까지 다 나온다. `-XX:+UnlockDiagnosticVMOptions`를 앞에 줘야 쓸 수 있는 옵션이다. 여기선 `CompileCommand`로 `Mix::mix`만 골라 찍었다.

```sh
javac Mix.java
java -Xbatch \
  -XX:+UnlockDiagnosticVMOptions \
  -XX:+PrintCompilation \
  -XX:CompileCommand=print,Mix::mix \
  Mix > mix.log 2>&1
```

맥(arm64), Temurin 25.0.4.1에서 나온 첫 컴파일은 C1이었다. 밑에 4단계 `Compiled method (c2)`까지 내려가도 `ADD`고 뭐고 글자가 안 보인다. 앞에 경고가 하나 있었다.

```text
Loading hsdis library failed
```

기계어를 읽어서 명령어 이름으로 풀어 주는 [hsdis](https://github.com/openjdk/jdk/blob/jdk-25%2B36/src/utils/hsdis/README.md)가 따로 필요했다. OpenJDK를 빌드할 때 Capstone이나 LLVM, GNU binutils 중 하나를 골라 `make build-hsdis`, `make install-hsdis`로 붙이는 방법이 있다.

기계어 자체는 이미 찍혀 있다. C2 쪽에서 아래 네 덩어리를 떼어 냈다. 첫 줄 맨 끝하고 다음 줄 첫 세 개다.

```text
2b00 020b | 6a1d 1e53 | 5f01 026b | 40c1 821a
```

## 6a1d 1e53

두 번째 것만 보면 메모리에 `6a 1d 1e 53` 순으로 들어 있다. 리틀엔디언이라 32비트짜리 수로 읽으면 `0x531e1d6a`다. 바이트를 그대로 쓸 거면 뒤집을 필요가 없다. `mix.s` 파일에다 순서대로 넣고 Xcode 명령줄 도구로 풀었다.

```text
.text
.byte 0x2b,0x00,0x02,0x0b
.byte 0x6a,0x1d,0x1e,0x53
.byte 0x5f,0x01,0x02,0x6b
.byte 0x40,0xc1,0x82,0x1a
```

```sh
clang -c mix.s -o mix.o
xcrun llvm-objdump -d mix.o
```

```text
0: 0b02002b  add    w11, w1, w2
4: 531e1d6a  ubfiz  w10, w11, #2, #8
8: 6b02015f  cmp    w10, w2
c: 1a82c140  csel   w0, w10, w2, gt
```

`add`에서 `w1`하고 `w2`를 더해서 `w11`에 넣었다. 처음에 쓴 두 쌍의 수를 여기에 대입해 보면 둘 다 257이다. 바로 밑에서 `w11`의 끝 8비트를 떼다가 `w10`의 2번 비트부터 넣는다. `#2`하고 `#8`이 그거다. `masked`에 들어갈 1은 따로 구경할 새도 없이 `w10`이 벌써 4다.

`cmp`는 뺄셈 명령 `SUBS`의 별칭이다. `w10`에서 `w2`를 빼고 뺀 값은 버린다. 이때 남긴 조건 플래그를 맨 밑의 `csel`이 보고 큰 경우엔 `w10`을, 나머지는 `w2`를 골라 `w0`에 넣는다. 처음에 자바에다 쓴 `>`가 여기 와서 도로 `gt`로 나왔다.

저 비교만 떼어 놓으면 `AtomicInteger.compareAndSet`에도 compare가 있다. 그런데 `cmp` 해 놓고 값이 같으면 메모리에 쓰겠다고 그다음 줄에 따로 적으면 그사이 다른 코어에서 바꿀 수 있다. CAS는 비교해서 바꾸는 데까지 원자적으로 해야 한다. ALU에서 두 수를 빼는 것만으로는 안 된다.

## 뒤에 200만 번을 더 부른 이유

처음 두 번만 호출했으면 `if`의 양쪽은 다 타 봐도 C2로 컴파일한 `mix`를 못 봤을 거다. 뒤에 200만 번 더 부를 때는 `b`에 0부터 999까지 돌아가며 넣었다. 이때 만든 코드엔 저 `if` 때문에 어디로 건너뛰는 명령이 없다.

`cmp` 다음에 조건에 따라 점프하는 `B.cond`가 왔다면 CPU가 그다음에 실행할 쪽을 잘못 짚어서 미리 하던 일을 버릴 수도 있다. 여기선 `csel`로 값만 골랐다. 다른 입력으로 돌려도 C2가 매번 이렇게 만들어 줄까?

```bash
java -XX:+PrintFlagsFinal -version | grep -i -E "ConditionalMove|CMove"
```

`ConditionalMoveLimit`하고 `UseCMoveUnconditionally`가 나오긴 한다. C2가 어느 때 분기를 남기고 어느 때 조건부 선택으로 바꾸는지, 그때 이 값들이 어떻게 쓰이는지까지는 확인하지 못했다.

예를 들어 `b`에 1024만 넣어 주면 하위 8비트를 다 켜고 두 칸을 밀어 봐야 1020이다. 천만 번을 불러도 `return shifted;`를 한 번도 안 탄다. HotSpot이 실행하면서 모은 분기 횟수부터 달라진다. JMH에 `perfasm`을 붙여 봐도 그건 `b`에 1024만 줬을 때의 기계어다.
