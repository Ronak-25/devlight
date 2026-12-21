//! Render time for large documents (release build):
//! cargo test --release --test markdown_perf -- --ignored --nocapture
use devlite_lib::markdown::{render, NoImages};
use std::time::Instant;

fn sample(target_bytes: usize) -> String {
    let unit = "## Section heading\n\nSome *emphasis*, **strong**, `code` and a [link](https://example.com).\n\n\
- [x] done item\n- [ ] open item\n\n| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n\n\
```rust\nfn main() { println!(\"hi\"); }\n```\n\n> quote line\n\n<details><summary>more</summary>hidden</details>\n\n";
    unit.repeat(target_bytes / unit.len() + 1)
}

#[test]
#[ignore]
fn render_times() {
    for kb in [10, 100, 1024, 5 * 1024] {
        let doc = sample(kb * 1024);
        render(&doc, &NoImages); // warm-up (sanitiser setup)
        let runs = 5;
        let mut times: Vec<f64> = (0..runs)
            .map(|_| {
                let t = Instant::now();
                let html = render(&doc, &NoImages);
                assert!(html.len() > doc.len() / 2);
                t.elapsed().as_secs_f64() * 1000.0
            })
            .collect();
        times.sort_by(f64::total_cmp);
        println!(
            "{:>5} KB: median {:.1} ms (min {:.1}, max {:.1})",
            kb,
            times[runs / 2],
            times[0],
            times[runs - 1]
        );
    }
}
