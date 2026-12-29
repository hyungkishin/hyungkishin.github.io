---
title: "seats[0]을 지워도 첫 번째 표가 남아 있다"
description: "표 두 장을 서로 물려 놨다. 둘 사이를 끊은 적은 없는데 두 번째 표를 배열에서 빼고 GC를 하자 첫 번째 표를 가리키던 약한 참조가 비었다."
date: 2026-12-28
update: 2026-12-28
tags:
  - Java
  - JVM
  - GC
  - 메모리 누수
---

표를 두 장 묶어서 판다고 하자. 한 장만 있어도 같이 산 표를 찾을 수 있게 양쪽에 `pair`를 달아 줬다. 그럼 두 장 다 취소했을 때는 저 `pair`도 일일이 끊어 줘야 GC가 치울 수 있을까?

`seats`라는 배열에 한 장씩 넣었다가 순서대로 빼 봤다.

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

`a`는 분명히 위에서 `new Ticket()`으로 만들었는데 맨 밑에 `a.refersTo(null)`이 있다. `Ticket`에는 저런 메서드가 없다. `var`를 풀어 쓰면 이렇다.

```java
// sell 안
Ticket a = new Ticket();

// main 안
WeakReference<Ticket> a = sell();
```

`sell`에서 그냥 `return a;` 해 주고 `main`에서 두 칸 다 비운 다음 `a.pair`를 출력해 보면 안 되나. 그러면 출력을 해야 하니까 첫 번째 표가 필요하고 거기 매달린 두 번째 표도 필요하다. 표 없어졌나 보겠다고 내가 끝까지 들고 있게 된다.

그래서 첫 번째 표를 가리키는 [약한 참조](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/ref/WeakReference.html)를 하나 받아 왔다. 나중에 GC가 첫 번째 표에 약한 참조로만 갈 수 있다고 판단하면 그 참조를 비운다. 그때 [`refersTo(null)`](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/ref/Reference.html#refersTo(T))이 `true`가 된다. `for`문에서 `i`는 바뀌는데 맨 밑에 찍는 `a`는 두 번 다 이거다.

```sh
javac Tickets.java
java -XX:+UseSerialGC \
  -Xlog:gc::none Tickets
```

macOS에서 Temurin 25.0.4.1에 Serial GC를 줬다. 시간하고 힙 크기를 빼고 보면 이렇게 나왔다.

```text
Using Serial
GC(0) Pause Full (System.gc()) ...
false
GC(1) Pause Full (System.gc()) ...
true
```

`seats[0]`을 지운 다음엔 `false`다. 아직 첫 번째 표가 있다. 꺼내려면 `seats[1].pair` 하면 된다.

두 번째엔 `seats[1]`을 지웠다. `b.pair`는 건드리지도 않았으니 거기엔 여전히 첫 번째 표가 있을 텐데, 이제 `b`를 가져올 데가 없다. `a.pair` 하면 되긴 한다. 그 `a`를 가져오려고 지금 `b`를 찾고 있는데.

![위에서는 seats의 1번 칸으로 두 표에 다 갈 수 있다. 아래에서는 두 표가 서로를 가리키지만 배열에서 어느 쪽으로도 갈 수 없다.](./couple-seats.svg)

## 배열까지만 표시하고 끝났다

`sell` 안에서는 `a`, `b` 하면 둘 다 가져다 쓸 수 있었다. `main`이 배열을 비우기 시작할 땐 이미 `sell`에서 리턴하고 그때 쓰던 지역 변수도 없다. `Tickets` 클래스에 `static`으로 잡아 둔 `seats`는 살아 있으니 여기서부터 그림의 [강한 참조](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/ref/package-summary.html)를 따라가 봤다.

[『자바 최적화』 4장](/books/optimizing-java/chapter-04-gc/)의 Mark and Sweep에서 마킹을 한다는 게 이거다. 위 그림에선 배열을 보고 `b`에 표시하고 `b.pair`를 보고 `a`에도 표시한다. 그다음 `a.pair`에서 `b`가 또 나왔다. 이미 표시한 거라 더 따라갈 일이 없다. 아래 그림에선 배열까지 표시하고 나면 표 쪽으로 갈 데가 아예 없다. 빙빙 돌기는커녕 시작도 못 한다.

그런데 다른 스레드가 미리 `seats[1]`을 꺼내다가 잠시 후에 그 표를 출력할 거라면 아래 그림에 화살표가 하나 빠졌다. 그 스레드가 스택이나 레지스터에 들고 있는 `b`에서부터 두 장을 다 찾을 수 있다. 네이티브 코드가 [JNI 전역 참조](https://docs.oracle.com/en/java/javase/25/docs/specs/jni/design.html)로 표를 잡아 둬도 그렇다. GC가 객체를 찾아갈 때 출발점으로 삼는 이런 참조들이 GC 루트다.

마킹이 끝나고 나서 수집할 영역을 훑어 표시가 없는 자리를 다시 쓸 수 있게 하는 게 sweep이다. 예제에 쓴 [Serial Full GC 소스](https://github.com/openjdk/jdk25u/blob/jdk-25-ga/src/hotspot/share/gc/serial/serialFullGC.cpp#L697-L738)를 열어 보면 표시가 끝난 다음에 주소 계산을 한다. 살아 있는 객체들을 한쪽에 모으려고 옮겨 갈 주소를 구해 놓고, 참조도 고쳐 놓고 나서 옮긴다. `true` 하나 찍힌 걸로는 약한 참조가 비었다는 것만 알지 표가 있던 자리에 벌써 다른 걸 썼는지까지는 모른다.

## false가 두 번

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

똑같은 코드에 옵션 하나 더 줬더니 이렇다. 저 `false` 두 개만 보면 정말로 서로 물고 있어서 못 치운 것 같다. 그런데 위에서 봤던 두 줄이 통째로 없어졌다. `GC(0)`도 `GC(1)`도 없다.

[`System.gc()`](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/System.html#gc())를 호출해도 요청을 무시하라고 했다. 두 번째 칸을 비우고 `println`까지 오는 동안 GC를 한 번도 안 했다. 맨 처음 봤던 `false`하고 글자만 같다. 그땐 `Pause Full`까지 하고 났는데도 첫 번째 표로 가는 길이 하나 남아 있었다.

캐시에 든 객체가 Old에 있는 걸 보고 [많이 읽힌 객체가 Old로 간다고 두 번이나 답했다](/books/keyword-study/02-jvm-gc/). 위에다 `seats[1].pair`를 몇 번이나 썼는데 정작 자바 코드에선 저걸 한 번도 읽은 적이 없다. 그래도 첫 번째 GC를 잘만 살아남았다.

취소된 표를 캐시에서 하나만 빼고 짝은 그대로 놔뒀다고 치자. 그 뒤로 아무도 조회하지 않아도 캐시에서 두 장에 다 갈 수 있으니 GC 때마다 살아남아서 Old로 갈 수도 있다. 이렇게 다 쓴 표가 계속 쌓이면 메모리 누수다. 한 장 덜 지웠는데 버리지 못하는 표는 두 장이다.
