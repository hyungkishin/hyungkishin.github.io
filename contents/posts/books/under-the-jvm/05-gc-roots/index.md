---
title: "배열을 비운 뒤에도 남는 순환 참조"
description: "seats[0]을 비워도 seats[1].pair로 첫 번째 객체를 가져올 수 있다. 두 칸을 다 비운 다음에도 두 객체는 여전히 서로를 가리킨다."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - GC
  - 메모리 누수
---

GC가 안 쓰는 객체를 치워 준다는 말에서 ‘안 쓴다’는 게 좀 애매하다. 캐시에 넣어 놓고 한 번도 안 꺼내 본 객체도 안 쓰는 객체인데.

[『자바 최적화』 4장](/books/optimizing-java/chapter-04-gc/)에서 어떤 객체가 Old 영역으로 가느냐는 질문에도 많이 읽힌 객체라고 답했다. GC 때마다 살아남아서 가는 건데, 그럼 한 번도 읽히지 않은 객체가 계속 살아남을 수도 있겠다.

아래 코드에서는 `seats` 배열에 표 두 장을 넣어 두고 한 번도 꺼내지 않는다. 한쪽에서 `pair`를 읽으면 다른 쪽 표가 나오게만 해 뒀다.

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

`var a = sell();`에서 `var`를 풀어 쓰면 `WeakReference<Ticket> a`다. `sell()` 안에도 `a`가 있는데 그쪽은 `Ticket`이다.

`sell()`에서 그냥 `return a;`를 하고 `main`에서 GC가 끝난 다음에 `a.pair`를 출력한다고 해 보자. 배열을 다 비워도 다음 줄에서 내가 `a`를 써야 한다. 지워도 되는지 확인하려고 짠 코드 때문에 두 객체를 다 살려 둬야 한다.

그래서 첫 번째 표를 [약한 참조](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/ref/WeakReference.html)에 담아 반환했다. GC가 이 약한 참조를 거쳐야만 표에 닿을 수 있다고 판단하면 그 참조를 비운다. [`a.refersTo(null)`](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/ref/Reference.html#refersTo(T))은 그때 `true`를 돌려준다. 배열은 0번, 1번 순으로 비우지만 `refersTo`는 두 번 다 첫 번째 표에 걸어 둔 약한 참조를 확인한다.

```sh
javac Tickets.java
java -XX:+UseSerialGC \
  -Xlog:gc::none Tickets
```

macOS의 Temurin 25.0.4.1에서 실행한 결과다. Full GC가 끝날 때마다 그 아래에 `refersTo`의 반환값이 한 줄씩 있다. 힙 크기와 시간은 생략했다.

```text
Using Serial
GC(0) Pause Full (System.gc()) ...
false
GC(1) Pause Full (System.gc()) ...
true
```

`seats[0]`을 비우고 나서도 `false`다. 아직 `seats[1].pair`로 첫 번째 표를 가져올 수 있다. `sell()`에서 `b.pair = a;`를 해 뒀으니까.

`true`가 나온 건 `seats[1]`까지 비운 다음이다. `b.pair`는 여전히 `a`인데, 이제 `b`를 어디서 가져오나. `a.pair`에서 가져오려면 처음에 찾던 `a`가 있어야 한다. 두 표를 만들 때 썼던 지역 변수는 `sell()`이 끝날 때 이미 없어졌다.

## GC 루트

만약 다른 스레드가 `seats[1]`을 미리 꺼내서 잠시 뒤에 쓸 거라면 두 번째도 `false`가 된다. 그 스레드의 스택이나 레지스터에 `b`를 가리키는 참조가 남아 있기 때문이다. 자바 밖에서 [JNI의 강한 전역 참조](https://docs.oracle.com/en/java/javase/25/docs/specs/jni/design.html)로 객체를 들고 있기도 하다. JVM은 이런 참조들을 출발점으로 삼는다. 이게 GC 루트다.

이 예제에서 두 표로 가는 [강한 참조](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/ref/package-summary.html)를 따라가려면 `Tickets` 클래스의 `static` 필드인 `seats`를 거쳐야 한다. `main`이 실행 중이라 배열 자체는 계속 살아 있다. GC가 처음 만나는 객체에 표시를 하면서 참조를 따라가면 이렇게 된다.

![seats에서 두 표로 이어지는 강한 참조만 그렸다. main에 있는 약한 참조는 생략했다.](./couple-seats.svg)

위에서는 배열에서 `b`로, `b.pair`에서 `a`로 간다. `a.pair`를 따라가면 아까 표시한 `b`가 또 나온다. 이미 봤으니 더 따라가지 않는다. 아래에서는 배열까지만 표시한다. 두 표가 서로를 참조하는 건 위아래가 똑같다.

책의 Mark and Sweep에서 여기까지가 mark다. sweep은 수집할 영역을 훑어서 표시가 안 된 객체 자리를 다시 쓸 수 있게 하는 과정이다. 예제에 쓴 [HotSpot의 Serial Full GC](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/serial/serialFullGC.cpp#L697-L738)는 표시를 마친 뒤 살아남은 객체를 옮길 주소를 계산하고, 참조를 고친 뒤 객체를 한쪽으로 모은다.

`true`가 찍힌 시점에 약한 참조가 비워진 건 확인했지만 표가 있던 자리를 언제 다시 썼는지는 알 수 없다. 아예 [`System.gc()` 요청](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/System.html#gc())을 무시하게 하면 같은 코드에서 결과가 또 달라진다.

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

이번엔 두 번째도 `false`다. 배열 두 칸을 똑같이 비웠는데 중간에 Full GC를 한 번도 안 했다. 이 출력만 보고 어디선가 두 표를 계속 참조한다고 결론을 내릴 수는 없다.

캐시에 넣어 놓고 안 꺼내 보는 건 그림 위쪽에 해당한다. `seats[1].pair`를 실제로 읽은 코드는 위 예제에 한 줄도 없다. 그래도 읽을 수는 있다. 캐시가 살아 있는 동안 이렇게 쓰지 않는 항목을 계속 쌓아 두면 메모리가 샌다.
