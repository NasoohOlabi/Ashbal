use serde_json::{Value, json};

use super::model::Rubric;

pub(super) fn catalog() -> Vec<(String, Rubric)> {
    let data: Value =
        serde_json::from_str(include_str!("templates.json")).expect("valid preset catalog");
    data["templates"].as_array().expect("templates").iter().map(|template| {
        let keys = template["items"].as_array().expect("item keys");
        let template_id = template["id"].as_str().expect("template id");
        let items: Vec<_> = keys.iter().map(|key| {
            let mut item = data["items"].as_array().expect("items").iter()
                .find(|item| item["id"] == *key).expect("known preset item").clone();
            if let Some(scale) = item.as_object_mut().expect("item").remove("scale") {
                item["options"] = data["scales"][scale.as_str().expect("scale id")].clone();
            }
                    if item["type"] == "count" {
                        item.as_object_mut().expect("item").remove("min");
                    }
            item
        }).collect();
        let sections = if matches!(template_id, "daily" | "ramadan") {
            vec![
                json!({"id":"prayers","label":{"ar":"الصلوات الخمس","en":"Five prayers"},"items":items[..5]}),
                json!({"id":"activities","label":{"ar":"بقية الأعمال","en":"Other activities"},"items":items[5..]}),
            ]
        } else {
            vec![json!({"id":"questions","label":{"ar":"الأسئلة","en":"Questions"},"items":items})]
        };
        let rubric: Rubric = serde_json::from_value(json!({
            "label":template["label"], "sections":sections,
            "cap":if template_id == "reuse" { 5 } else { 10 },
            "hideMarks":template_id == "reuse",
            "noteGuidance":data["examplePolicy"]["note"]["guidance"],
        })).expect("valid rubric shape");
        assert!(rubric.issues().is_empty(), "invalid built-in rubric");
        (template_id.to_owned(), rubric)
    }).collect()
}
