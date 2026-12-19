fn main() {
    // Workaround for tauri-build <= 2.6 on Cargo >= 1.100 with *-pc-windows-gnu:
    // Cargo 1.100 nested `build/<pkg>/<hash>/out`, causing 3x `.parent()` to land on `build/`.
    #[cfg(all(windows, target_env = "gnu"))]
    if let Ok(out_dir) = std::env::var("OUT_DIR") {
        let p = std::path::Path::new(&out_dir);
        if let Some(p3) = p.parent().and_then(|x| x.parent()).and_then(|x| x.parent()) {
            if p3.file_name().and_then(|n| n.to_str()) == Some("build") {
                let _ = std::fs::create_dir_all(p3.join("build"));
            }
        }
    }
    tauri_build::build();
}
