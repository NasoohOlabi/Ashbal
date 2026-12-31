use std::{env, fs};

#[expect(
    clippy::print_stdout,
    reason = "Cargo reads build directives from stdout"
)]
fn main() {
    println!("cargo:rerun-if-env-changed=ASHBAL_SITE");
    let slug = env::var("ASHBAL_SITE").unwrap_or_else(|_| "al-bouti".into());
    assert!(
        !slug.is_empty()
            && slug
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-'),
        "invalid ASHBAL_SITE"
    );
    let path = format!("../sites/{slug}/site.json");
    println!("cargo:rerun-if-changed={path}");
    let site: serde_json::Value =
        serde_json::from_slice(&fs::read(path).expect("missing site profile"))
            .expect("invalid site profile");
    // These values go into HTML text and double-quoted attributes, never scripts.
    for (field, key) in [
        ("nameAr", "SITE_NAME_AR"),
        ("nameEn", "SITE_NAME_EN"),
        ("palette", "SITE_PALETTE"),
    ] {
        let value = site[field].as_str().expect("missing site field");
        assert!(
            !value.trim().is_empty()
                && !value.contains(['<', '>', '&', '"', '_'])
                && !value.chars().any(char::is_control),
            "invalid site field {field}"
        );
        println!("cargo:rustc-env={key}={value}");
    }
}
