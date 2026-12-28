---
title: "내 표를 취소했는데 옆자리 표까지 취소해야 사라진다"
description: "서로를 가리키는 커플석 두 장에서 첫 번째 표를 찾아간다. GC 루트부터 한 칸씩 표시해 보고, Serial GC를 두 번 요청한 뒤 약한 참조에 남은 값을 확인한다."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - GC
  - 메모리 누수
---

영화관에 커플석을 만들었다고 치자. 좌석은 두 개고 한쪽 표에서 옆자리 표도 볼 수 있다.

```java
a.pair = b;
b.pair = a;
seats[0] = a;
seats[1] = b;
```

내 표가 a다. 취소했으니 `seats[0] = null;`로 비웠다. 이제 a는 지워도 될까?

`seats[1].pair` 하면 나온다.

그럼 옆자리까지 취소하면? 여전히 b가 a를 가리킨다. 아까도 b가 a를 가리켰고 지금도 똑같이 가리키는데, 왜 이번엔 둘 다 지워도 될까.

## b는 어디서 가져왔지

방금 a를 얻으려고 쓴 코드에서 `.pair`를 가려 봤다. 앞에 `seats[1]`이 남는다. 첫 번째 취소 뒤엔 여기서 b를 꺼냈다. 두 번째 취소 뒤엔 여기부터 `null`이다.

![첫 취소 뒤에는 좌석 배열의 1번 칸에서 b를 거쳐 a에 닿는다. 양쪽 취소 뒤에는 표 두 장 사이에만 화살표가 남는다.](./couple-seats.svg)

물론 누군가 손에 b를 쥐고 있으면 얘기가 다르다. 취소 처리 중인 스레드가 b를 지역 변수에 받아 뒀다가 다음 줄에서 환불 금액을 읽는다면? 두 자리 다 비워도 그 변수에서 b로, b에서 다시 a로 갈 수 있다.

그래서 출발점이 필요하다. JVM이 살아 있는 스레드의 스택이나 레지스터에서 찾아낸 유효한 참조, 네이티브 코드가 [JNI로 보관한 강한 전역 참조](https://docs.oracle.com/en/java/javase/25/docs/specs/jni/design.html) 같은 것들이다. 여기서부터 힙을 따라간다. 이 출발점들을 GC 루트라고 한다. 예제에서는 실행 중인 애플리케이션 클래스의 `static` 필드를 통해 좌석 배열에도 계속 닿을 수 있게 했다.

이렇게 루트에서 [강한 참조](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/ref/package-summary.html)를 따라가서 만날 수 있으면 그 객체에 강하게 도달할 수 있다고 한다.

첫 번째 취소 직후로 돌아가 보자. GC는 처음 만난 객체에 표시하고 그 안에 든 참조도 따라간다. 좌석 배열, b, a. 그다음은 b인데.. 얘는 아까 봤으니 여기서 그만. 이렇게 표시가 끝나는 게 **mark**다. 이제 수집할 영역을 훑으면서 표시하지 않은 객체 자리를 다시 할당할 수 있게 돌려놓는다. 이게 **sweep**이다.

두 번째 취소 뒤엔 배열까지만 표시된다. 표 두 장은 서로를 아무리 열심히 가리켜 봐야 둘 중 하나라도 먼저 찾아가야 그다음이 있다.

반대로 영화가 끝난 지 3년이 지나도록 그 배열이 살아 있고 한 자리가 안 비었다고 치자. 두 장 다 남는다. 한 번도 조회하지 않았다는 사정까지 GC가 알 수는 없다. 이 상태로 상영 회차마다 좌석 배열을 쌓아 두면 자바에서도 메모리가 샌다.

## 지워졌는지 보려면 일단 내가 들고 있어야 하는데

확인하려고 표를 따로 챙겨 뒀다가 GC가 끝나고 그 표의 환불 내역을 읽는다고 치자. 그럼 확인하겠다고 길을 하나 더 만들어 버린다.

자바에는 대상이 사라져도 괜찮은 참조가 있다. [약한 참조](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/ref/WeakReference.html)다. 첫 번째 표를 이걸로만 받아 오고, 발권할 때 쓴 지역 변수는 `sell()` 안에 두고 나왔다.

```java
import java.lang.ref.WeakReference;

public class Tickets {
  static class Ticket {
    Ticket pair;
  }

  static Ticket[] seats =
      new Ticket[2];

  static WeakReference<Ticket>
      sell() {
    var a = new Ticket();
    var b = new Ticket();
    a.pair = b;
    b.pair = a;
    seats[0] = a;
    seats[1] = b;
    return new WeakReference<>(a);
  }

  public static void main(
      String[] args) {
    var a = sell();
    for (int i = 0;
         i < seats.length; i++) {
      seats[i] = null;
      System.gc();
      System.out.println(
          a.refersTo(null));
    }
  }
}
```

`main`의 a에는 약한 참조 객체가 들어 있다. [`refersTo(null)`](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/ref/Reference.html#refersTo(T))은 그 안에서 표를 가리키던 참조가 비워졌는지 묻는다.

```sh
javac Tickets.java
java -XX:+UseSerialGC \
  -Xlog:gc::none Tickets
```

macOS, Temurin 25.0.4.1에서 Full GC 두 줄은 괄호 뒤를 줄였다.

```text
Using Serial
GC(0) Pause Full (System.gc()) ...
false
GC(1) Pause Full (System.gc()) ...
true
```

옆자리까지 비워야 `true`가 나왔다. 확인한 건 두 번째 GC 요청 뒤에 약한 참조가 비워졌다는 것까지다. 실제 메모리 몇 바이트가 언제 재사용됐는지는 이 출력으로 알 수 없다. 위에서 그려 본 단순한 mark and sweep과 달리 [HotSpot의 Serial Full GC](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/serial/serialFullGC.cpp#L697-L738)는 표시한 뒤 옮길 주소를 계산하고 참조도 고쳐서 살아 있는 객체를 모은다.

그런데 표 두 장을 다 취소하고도 `false`가 두 번 나오게 할 수 있다. 이번에도 요청 두 번은 그대로 두고 JVM 옵션 하나만 추가했다.

```sh
java -XX:+UseSerialGC \
  -Xlog:gc::none \
  -XX:+DisableExplicitGC Tickets
```

```text
Using Serial
false
false
```

이번엔 중간에 Full GC가 한 줄도 없다. [`System.gc()`는 요청](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/System.html#gc())이고 이 옵션으로 그 요청을 무시했다. 표를 찾으러 갈 길은 똑같이 끊겼다. 아직 그걸 확인하러 온 GC가 없었을 뿐이다.
