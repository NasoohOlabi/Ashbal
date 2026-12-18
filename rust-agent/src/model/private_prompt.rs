use serde_json::{Value, json};

use super::{Language, intent, schema};

pub(super) const INSTRUCTIONS: &str = "Plan an Ashbal lookup using fixed bilingual intent cues and opaque handles. The application resolves handles locally and renders factual answers from authorized records. Do not write answers or invent identifiers, dates, numeric values or literals. A handle can be used only in its matching field. Use the requested date handle when one is present. For a single session use a discovered course, the requested date and view=session. Find a student using a phrase handle. Discovery yields a handle only for a locally selected match. Read additional evidence if necessary. When a selection is ambiguous or missing, use ask_question with kind date, course, student or detail. If the function is unavailable, the read-only compatibility markers are ASK_DATE, ASK_COURSE, ASK_STUDENT and ASK_DETAIL. To propose an explicit change use the available review function and the current handles, including the saved event handle or null for a genuinely unmarked row. Use new_record only when explicitly creating a course or an enrollment. The application requests separate human confirmation. A workbook requires an explicit download request.";

// Canonical categories never include the user's spelling, capitalization or word order.
// The closed vocabulary recognizes ordinary Levantine and English requests.
const WORDS: &[(&str, &str)] = &[
    (
        "lookup",
        "show list find check search see look tell display get retrieve view read اعرض ارني ورجيني فرجيني شوف شيك ابحث دور جيب",
    ),
    (
        "count",
        "count many total totals number percentage rate كم قديش عدد مجموع نسبة",
    ),
    (
        "course",
        "course courses class classes coursebook دورة الدوره الدورة دورات الدورات حلقة الحلقة حلقات الحلقات صف الصف",
    ),
    (
        "student",
        "student students learner learners pupil pupils roster طالب الطالبة طلاب الطلاب الطالب طالبة طلبة التلاميذ",
    ),
    (
        "attendance",
        "attendance attendence attend attended attending attendance حضر حضروا يحضر بيحضروا حضور الحضور حضوري",
    ),
    ("present", "present حاضر حاضرة حاضرين حاضرون الحاضرين"),
    (
        "absent",
        "absent absence absences غاب غابوا غياب الغياب غيابي غائب غائبة غائبين الغائبين غايب غايبين",
    ),
    ("excused", "excused معذور معذورة معذورين المعذورين"),
    ("unmarked", "unmarked مسجل يسجل"),
    ("my_record", "my mine personal حضوري غيابي دوراتي"),
    (
        "overview",
        "summary overview compare trend progress average across history between chart summaries مقارنة قارن سجل ملخص نظرة تقدم خلال متوسط رسم",
    ),
    ("note", "note notes notebook ملاحظة ملاحظات الملاحظات دفتر"),
    (
        "grade",
        "grade grades score scores result results marks theory practical علامة علامات العلامات درجة درجات نتائج نتيجة عملي نظري",
    ),
    (
        "membership",
        "enroll enrollments enrollment members membership roster enrolled withdraw تسجيل التسجيل عضوية الاعضاء اعضاء ضم انسحاب",
    ),
    (
        "file",
        "report reports workbook download attachment spreadsheet excel xlsx export تقرير التقارير تحميل تنزيل ملف اكسل تصدير",
    ),
    ("account", "account accounts profile حساب حسابي الحساب ملفي"),
    (
        "details",
        "details detail information named تفاصيل معلومات بيانات",
    ),
    (
        "change",
        "mark update edit adjust set change record save add create new remove correct revise سجل عدل غير حط احفظ ضيف اضف انشئ جديد تصحيح",
    ),
    ("open", "open opened active مفتوح افتح نشط"),
    ("close", "close closed inactive مغلق اغلق اغلاق"),
    ("reason", "reason because why سبب بسبب ليش لماذا"),
    ("today", "today اليوم هاليوم"),
    ("yesterday", "yesterday امس مبارح امبارح"),
    (
        "relative_date",
        "tomorrow previous next past last week month year monday tuesday wednesday thursday friday saturday sunday بكرا بكرة قبل الماضي الاسبوع الشهر هالاسبوع هالشهر الاثنين الثلاثاء التلاتا الاربعاء الخميس الجمعة السبت الاحد",
    ),
    (
        "followup",
        "instead correction sorry meant and then actually rather عفوا قصدي بالاحرى لا طيب",
    ),
];

const CONNECTORS: &str = "about after all an are as at be by can could did do does for from give had has have how i in into is it me of on one or please the their there these they this to up was were what when where which who will with would you your a s n t ال في من عن على عند الى كيف شو وين متى مين ممكن لو سمحت رجاء اذا او و هو هي انا انت ما هاد هاي هدول كان كانت يوم رقم";

pub(super) fn facts(question: &str) -> (Vec<&'static str>, Vec<String>) {
    let tokens = schema::regex(r"[\p{L}\p{M}\p{Nd}_]+(?:[-.][\p{L}\p{M}\p{Nd}_]+)*")
        .expect("planning word pattern");
    let quoted = schema::regex(r#"["«“]([^"»”\r\n]{1,200})["»”]"#).expect("planning quote pattern");
    let quotes: Vec<_> = quoted.captures_iter(question).collect();
    let mut cues = Vec::new();
    let mut phrases: Vec<_> = quotes
        .iter()
        .filter_map(|quote| quote.get(1))
        .map(|quote| quote.as_str().to_owned())
        .collect();
    let mut unknown: Option<(usize, usize)> = None;
    for token in tokens.find_iter(question) {
        let word = intent::words(token.as_str());
        let in_quote = quotes.iter().any(|quote| {
            quote
                .get(0)
                .is_some_and(|span| span.range().contains(&token.start()))
        });
        if in_quote {
            continue;
        }
        let mut recognised = false;
        for &(cue, vocabulary) in WORDS {
            if vocabulary
                .split_whitespace()
                .any(|candidate| candidate == word)
            {
                if !cues.contains(&cue) {
                    cues.push(cue);
                }
                recognised = true;
            }
        }
        let connector = CONNECTORS
            .split_whitespace()
            .any(|candidate| candidate == word);
        if recognised || connector {
            if let Some((start, end)) = unknown.take() {
                phrases.push(question[start..end].to_owned());
            }
        } else if let Some((_, end)) = &mut unknown {
            *end = token.end();
        } else {
            unknown = Some((token.start(), token.end()));
        }
    }
    if let Some((start, end)) = unknown {
        phrases.push(question[start..end].to_owned());
    }
    cues.sort_unstable();
    (cues, phrases)
}

pub(super) fn message(
    cues: &[&str],
    language: Language,
    intent: &str,
    followup: bool,
    date_scope: &str,
    references: Value,
) -> Vec<Value> {
    let subject = json!({
        "language":language.text("en","ar"),
        "intent":intent,
        "followup":followup,
        "dateScope":date_scope,
        "cues":cues,
        "references":references,
    });
    vec![
        json!({"role":"system","content":INSTRUCTIONS}),
        json!({"role":"user","content":subject.to_string()}),
    ]
}
