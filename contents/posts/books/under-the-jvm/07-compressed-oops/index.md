---
title: "Object[1]에서 Object[0] 크기를 빼 봤다"
description: "길이가 0인 배열은 16바이트, 1인 배열은 24바이트다. 이 둘만 가지고 참조 하나가 몇 바이트인지 계산하면 최대 힙을 31g로 줘도 8바이트가 나온다."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - 메모리
  - Compressed Oops
---

`Object[0]`이 16바이트, `Object[1]`이 24바이트. 참조 하나가 몇 바이트냐고 하면 24에서 16 빼서 8이라고 하겠다. 문제는 참조를 4바이트로 압축해서 쓰고 있을 때도 이렇게 나온다는 거다.

[5편에서 표 두 장 넣었던 배열](/books/under-the-jvm/05-gc-roots/)도 `new Ticket[2]` 한 줄이면 표는 한 장도 안 만들고 표를 가리킬 자리만 두 개 생긴다. `Object[]`도 마찬가지라서 아래 코드엔 `new Object()`가 한 번도 없다.

```java
import java.lang.instrument.*;

public class Slots {
  public static void premain(
      String args,
      Instrumentation vm) {
    Object[] samples = {
      new Object[0], new Object[1],
      new Object[1_000_000],
      new byte[1_000_000]
    };
    for (var sample : samples) {
      long bytes =
          vm.getObjectSize(sample);
      System.out.println(bytes);
    }
  }

  public static void main(
      String[] args) {}
}
```

자바 에이전트에서 [`getObjectSize`](https://docs.oracle.com/en/java/javase/25/docs/api/java.instrument/java/lang/instrument/Instrumentation.html#getObjectSize(java.lang.Object))에 배열을 넘기면 JVM이 그 배열 하나의 크기를 어림잡아 바이트로 돌려준다. 안에 든 참조를 따라가서 다른 객체 크기까지 더하진 않는다. `main`은 비워 놨다. 그 전에 `premain`에서 다 찍어 버려서.

```sh
javac Slots.java
printf 'Premain-Class: Slots\n' \
  > agent.mf
jar cfm slots.jar agent.mf \
  Slots.class
```

```sh
java -Xms64m -Xmx31g -XX:+UseG1GC \
  -XX:+PrintFlagsFinal \
  -javaagent:slots.jar \
  Slots > sizes.log
grep ObjectAlignmentInBytes sizes.log
grep UseCompressedOops sizes.log
tail -4 sizes.log
```

macOS에서 64비트 Temurin 25.0.4.1과 G1을 썼다. 최대 힙만 31g, 32g, 33g로 바꿨다. 가상 주소 공간을 크게 예약해서 여유가 있는 환경에서 하나씩 돌려야 한다. `ObjectAlignmentInBytes`는 셋 다 8, `UseCompressedOops`는 31g만 `true`였다. 32g하고 33g는 네 줄 다 똑같이 나왔다. 단위는 바이트다.

| 배열 | 31g | 32g, 33g |
| --- | ---: | ---: |
| Object[0] | 16 | 16 |
| Object[1] | 24 | 24 |
| Object[100만] | 4,000,016 | 8,000,016 |
| byte[100만] | 1,000,016 | 1,000,016 |

세 번째 줄에서 첫 줄을 빼면 400만하고 800만이 남는다. 백만으로 나누면 왼쪽은 4바이트, 오른쪽은 8바이트가 맞다. 맨 밑에 `byte`는 한 칸에 1바이트씩 숫자를 직접 넣으니 압축할 참조가 없고.

31g에서 한 칸짜리는 16에 4 더해서 20이면 되는데 24다. `ObjectAlignmentInBytes`가 8이라 그다음 객체도 8의 배수에서 시작해야 한다. 20바이트 뒤에 바짝 붙여서 만들 수가 없으니 4바이트를 남겨 두는 거다. 33g에선 그 4바이트까지 참조가 다 쓰고 있고. 백만 칸짜리는 400만이든 800만이든 8로 나눠떨어진다.

## 32g

[31GB하고 33GB 중 어느 쪽에 객체를 더 많이 넣을 수 있느냐](/books/keyword-study/02-jvm-gc/)는 데 나는 31GB일 수 있다고 했다. 32GB를 넘기면 압축이 풀려서 참조가 8바이트가 되니까.

‘넘기면’이라고 했는데 딱 32g를 줬을 때도 이미 `false`다. 세 번 다 시작할 때 힙은 `-Xms64m`로 줬다. 아직 32기가는커녕 1기가도 채울 일이 없는 코드인데 최대 힙을 얼마로 줬느냐에 따라 처음부터 달라진다.

[HotSpot에서 oop](https://docs.oracle.com/en/java/javase/25/vm/java-hotspot-virtual-machine-performance-enhancements.html)는 ordinary object pointer의 약자다. 자바 객체를 가리키는 포인터다. 이걸 4바이트로 줄이면 32비트니까 1바이트에 번호를 하나씩 매겨 봐야 2³²바이트, 4GiB까지밖에 못 간다.

한 칸짜리 배열 끝에 4바이트를 놀리면서까지 8의 배수에 맞춰 놨다. 그러고 보니 24바이트 뒤에 붙일 수 있는 객체를 가리킬 때 24를 다 쓸 필요가 없다. 기준 주소에서 8바이트씩 세 칸 갔으니 숫자 3만 써 둬도 된다. 어차피 21, 22, 23바이트 뒤에선 객체가 시작을 못 하니까.

![기준 주소에서 24바이트 떨어진 객체를 압축한 값 3으로 가리키는 예](./eight-byte-steps.svg)

거꾸로 주소를 구하는 [HotSpot 코드](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/oops/compressedOops.inline.hpp)는 3을 왼쪽으로 3비트 민다. 8을 곱한 셈이니 24가 되고 여기에 기준 주소를 더한다. 값이 0일 때는 `null`로 따로 처리한다.

여기까지 계산하면 `2³² × 8바이트 = 32GiB`. 딱 맞는데 왜 32g가 안 되나 해서 [최대 힙을 구하는 부분](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/runtime/arguments.cpp#L1411-L1442)을 보니, 저기서 또 뺀다.

```cpp
LP64_ONLY(return OopEncodingHeapMax
  - displacement_due_to_null_page);
```

힙 앞에 널 페이지를 둘 자리까지 저 32GiB 안에 있어야 한다. 페이지 크기를 힙 정렬 단위에 맞춰 올림한 만큼 빼고 나면 힙만 32GiB 달라고 한 건 들어갈 수가 없다. 31g에서 얼마를 더 줘도 되는지까지는 안 재 봤다.

## 33g에서 16바이트씩

8바이트씩 세서 모자라면 16바이트씩 세면 되겠다. 같은 32비트로 두 배 멀리까지 갈 수 있다. 33g는 그대로 두고 `ObjectAlignmentInBytes`만 16으로 바꿨다.

```sh
java -Xms64m -Xmx33g -XX:+UseG1GC \
  -XX:ObjectAlignmentInBytes=16 \
  -XX:+PrintFlagsFinal \
  -javaagent:slots.jar \
  Slots > aligned.log
grep UseCompressedOops aligned.log
tail -4 aligned.log
```

`UseCompressedOops`는 `true`. 아까 표 순서대로 보면 이렇다.

```text
16
32
4000016
1000016
```

세 번째 줄은 도로 4,000,016바이트가 됐다. 그런데 두 번째 줄이 32다. 참조 하나를 8바이트에서 4바이트로 줄였더니 정작 그거 하나 넣겠다고 만든 배열은 24바이트에서 32바이트로 커졌다. 20 다음에 오는 16의 배수가 32니까 이번엔 12바이트를 놀려야 한다.

`Object[1_000_000]` 하나에 넣으면 400만 바이트를 덜 쓴다. 똑같은 백만 개라도 `Object[1]`을 백만 개 만들면 하나에 8바이트씩, 배열에만 800만 바이트가 더 든다는 계산이 나온다.
