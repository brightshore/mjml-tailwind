# BenchmarkDotNet, 2026-12-01, Apple M5 Pro (18 cores), .NET 10.0.15, macOS arm64

card.mjml with examples/mjml-tailwind.config.json. In-process toolchain, 3 warmup + 15 measured iterations.

```
| Method | Render | Host        | Mean       | Error    | StdDev   | Gen0   | Allocated |
| Card   | False  | bun-native  |   752.0 us |  8.51 us |  7.54 us | 1.9531 |  15.28 KB |
| Card   | False  | clearscript |   815.8 us | 12.19 us | 11.41 us | 0.9766 |  15.71 KB |
| Card   | True   | bun-native  | 1,363.3 us | 41.43 us | 34.60 us | 3.9063 |  42.99 KB |
| Card   | True   | clearscript | 2,031.8 us | 66.96 us | 62.63 us | 3.9063 |  44.04 KB |
```

sidecar + jering (the run hit its 60 s cap during the last benchmark, sidecar with render; its 13 measured iterations ranged 1.38-1.45 ms):

```
// Benchmark: HostBench.Card: [Render=False, Host=jering]
Mean = 672.956 us, StdErr = 5.491 us (0.82%), N = 14, StdDev = 20.544 us
// Benchmark: HostBench.Card: [Render=False, Host=sidecar]
Mean = 606.507 us, StdErr = 3.618 us (0.60%), N = 15, StdDev = 14.013 us
// Benchmark: HostBench.Card: [Render=True, Host=jering]
Mean = 1.488 ms, StdErr = 0.006 ms (0.39%), N = 14, StdDev = 0.022 ms
// Benchmark: HostBench.Card: [Render=True, Host=sidecar]
```

ClearScript under BenchmarkDotNet, repeat check (4 processes each), RuntimeError: memory access out of bounds inside lightningcss-wasm:

```
bg run 1: exit=0 oob=0
bg run 2: exit=0 oob=0
bg run 3: exit=0 oob=0
bg run 4: exit=0 oob=0
nobg run 1: exit=134 oob=4
nobg run 2: exit=134 oob=4
nobg run 3: exit=134 oob=5
nobg run 4: exit=0 oob=0
```
