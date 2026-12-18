use std::collections::HashSet;

use super::{Language, Reply, TurnOutcome, bounded, clean_words, intent, matches};

impl TurnOutcome {
    pub fn apply_website_choices(&mut self) {
        if self.clarifying
            && let Reply::Answer(text) = &mut self.reply
        {
            let mut labels = HashSet::new();
            let needs_numbering = self
                .choices
                .iter()
                .any(|choice| !labels.insert(intent::words(&choice.label)));
            for (index, choice) in self.choices.iter().enumerate() {
                text.push_str("\n• ");
                if needs_numbering {
                    let option = self.language.text("Option", "الخيار");
                    text.push_str(&format!("{option} {} — ", index + 1));
                }
                text.push_str(&choice.label);
            }
            *text = bounded(text, 3500);
        }
    }

    pub fn apply_telegram_help(&mut self) {
        if let (Reply::Answer(text), Some(help)) = (&mut self.reply, self.help) {
            *text = help.telegram.into();
        }
    }
}

#[derive(Clone, Copy)]
pub(super) struct Help {
    pub(super) website: &'static str,
    pub(super) telegram: &'static str,
}

impl Help {
    pub(super) fn shared(text: &'static str) -> Self {
        Self {
            website: text,
            telegram: text,
        }
    }

    fn localized(
        lang: Language,
        en: &'static str,
        ar: &'static str,
        web_en: &'static str,
        web_ar: &'static str,
    ) -> Self {
        Self {
            website: lang.text(web_en, web_ar),
            telegram: lang.text(en, ar),
        }
    }
}

pub(super) fn inline_report(lang: Language) -> Help {
    Help::localized(
        lang,
        "The Ashbal site can show an inline table of recorded session attendance. Here I can share the report as text. I can’t run or render arbitrary HTML.",
        "يعرض موقع أشبال جدولاً ضمن المحادثة للحضور المسجّل. هون فيني أعرض التقرير كنص. ما فيني شغّل أو أعرض HTML مخصّص.",
        "On the Ashbal site, I can show an inline table from recorded session attendance. I can’t run or render arbitrary HTML.",
        "على موقع أشبال، فيني أعرض جدولاً ضمن المحادثة من سجل حضور الجلسة. ما فيني شغّل أو أعرض HTML مخصّص.",
    )
}

pub(super) fn no_html(lang: Language) -> &'static str {
    lang.text(
        "I can answer questions from the Ashbal records your account can access. I can’t run or render arbitrary HTML.",
        "فيني جاوب عن سجلات أشبال المتاحة لحسابك. ما فيني شغّل أو أعرض HTML مخصّص.",
    )
}

pub(super) fn account(lang: Language) -> Help {
    Help::localized(
        lang,
        "Open /menu → My account → Profile for account changes. Ask an administrator for help with access.",
        "افتح /menu ثم حسابي ثم الملف الشخصي لتعديل الحساب. اسأل المسؤول للمساعدة في صلاحية الدخول.",
        "Open Profile in Ashbal to manage your account. Ask an administrator for help with access.",
        "افتح الملف الشخصي في أشبال لإدارة حسابك. اسأل المسؤول للمساعدة في صلاحية الدخول.",
    )
}

pub(super) fn canned(question: &str, lang: Language) -> Option<Help> {
    let question = clean_words(question);
    let guidance = |en, ar, web_en, web_ar| Help::localized(lang, en, ar, web_en, web_ar);
    let shared = |en, ar| Help::shared(lang.text(en, ar));
    if matches(
        r#"^(hi|hello|hey|salam|مرحبا|اهلا|هلا|السلام عليكم|سلام|صباح الخير|مسا الخير)$"#,
        &question,
    ) {
        return Some(guidance(
            r#"Hello! Ask me about using Ashbal, or open /menu to get started."#,
            r#"أهلاً! اسألني عن استخدام أشبال، أو افتح /menu لنبدأ."#,
            "Hello! Ask me about using Ashbal.",
            "أهلاً! اسألني عن استخدام أشبال.",
        ));
    }
    if matches(
        r#"\b(privacy|who can (?:see|read) my (?:questions|messages))\b|خصوصي|مين بيشوف اسئلتي"#,
        &question,
    ) {
        return Some(shared(
            r#"The assistant uses the text of some questions to choose where to look. Leave out passwords, codes and phone numbers. Students can only see their own attendance."#,
            r#"يستخدم المساعد نص بعض الأسئلة ليحدد أين يبحث. لا ترسل كلمات المرور أو الرموز أو أرقام الهاتف. الطالب يشوف سجل حضوره فقط."#,
        ));
    }
    if matches(
        r#"^(what can (?:you|this bot) do|help(?: me)?|شو بتقدر تعمل|شو فيني اعمل)$"#,
        &question,
    ) {
        return Some(guidance(
            r#"Ask how to sign in or use Ashbal. If you’re a student, try “Show my attendance”. Staff can list courses or search for a student. Open /menu for more options."#,
            r#"اسأل كيف تسجّل الدخول أو تستخدم أشبال. إذا كنت طالباً، جرّب «أرني سجل حضوري». يمكن للمعلمين والمسؤولين عرض الدورات أو البحث عن طالب. افتح /menu للمزيد."#,
            "Ask how to use Ashbal. If you’re a student, try “Show my attendance”. Staff can list courses or search for a student.",
            "اسأل كيف تستخدم أشبال. إذا كنت طالباً فجرّب «أرني سجل حضوري». يمكن للمعلمين والمسؤولين عرض الدورات أو البحث عن طالب.",
        ));
    }
    if matches(r#"\bcancel\b|الغي الخطوه|الغي العمليه|كيف بلغي"#, &question)
    {
        return Some(guidance(
            r#"Send /cancel to leave the current step, then /menu to choose another task."#,
            r#"أرسل /cancel للخروج من الخطوة الحالية، ثم /menu لاختيار مهمة ثانية."#,
            "Choose Cancel on the proposed change to dismiss it.",
            "اختر إلغاء في التغيير المقترح لإغلاقه.",
        ));
    }
    if matches(
        r#"^(?:please )?(?:mark|record)\b.*\b(?:present|absent|excused)\b|^(?:سجل|حط)\s.*(?:حاضر|غائب|غايب|معذور)"#,
        &question,
    ) {
        return Some(guidance(
            r#"Open /menu, choose Take attendance and a course. Send a name and tap the match to save Present. Use Absent, Excused or Clear to correct it. Use Change date or Cancel when needed."#,
            r#"افتح /menu واختر تسجيل الحضور والدورة. أرسل اسماً واضغط النتيجة لحفظ حاضر. استخدم غائب أو معذور أو مسح للتصحيح. استخدم تغيير التاريخ أو إلغاء عند الحاجة."#,
            "Open Attendance, choose the course and date, then tap Present. Open the student’s name for Excused. Unchecked active members count as absent once the course has a mark on that date.",
            "افتح الحضور واختر الدورة والتاريخ، ثم اضغط حاضر. اضغط اسم الطالب لتسجيله معذوراً. بعد تسجيل أول علامة في هذا التاريخ، يُحسب كل طالب نشط في الدورة بلا علامة غائباً.",
        ));
    }
    if matches(
        r#"\b(show|list|who|which|find|what is my|what are my|give me)\b|مين|اي من|من غاب|من حضر|اعرض|ارني|اريني|ورجيني|ابحث|شو حضوري"#,
        &question,
    ) {
        return None;
    }
    if matches(r#"\b(code|codes)\b|كود|رمز"#, &question)
        && matches(r#"\b(expired|expire|expires)\b|انته|خلص|صلاحي"#, &question)
    {
        return Some(guidance(
            r#"A link code lasts five minutes. Send /cancel then /linkaccount. Sign in and approve again, then send the new eight-digit code by itself in this same private chat."#,
            r#"رمز الربط صالح لخمس دقائق. أرسل /cancel ثم /linkaccount. سجّل الدخول ووافق من جديد، ثم أرسل الرمز الجديد من ثمانية أرقام وحده في نفس المحادثة الخاصة."#,
            "Restart the Telegram account linking process to get a new code. A code lasts five minutes.",
            "أعد بدء ربط حساب تيليغرام لتلقي رمز جديد. صلاحية الرمز خمس دقائق.",
        ));
    }
    if matches(
        r#"\bwhat does excused mean\b|شو يعني معذور|ما معني معذور"#,
        &question,
    ) {
        return Some(shared(
            r#"Excused means the teacher marked the absence as excused. Ashbal counts it separately from Present and Absent."#,
            r#"معذور يعني أن المعلم سجّل غيابك بعذر. أشبال يحسبه بشكل منفصل عن حاضر وغائب."#,
        ));
    }
    if !matches(
        r#"\b(how|help|guide|steps|where|can i|what is|what are|explain)\b|كيف|شلون|شو الطريقة|كيفيه|وين|ساعدني|مساعده|ما هو|ما هي"#,
        &question,
    ) && !matches(
        r#"\b(expired|expire|lost|forgot|forgotten|reset|missing|problem|trouble|not working|doesnt work|does not work)\b|انته|ضاعت|نسيت|مشكله|ما عم|ما بقدر|ما وصل|ما بيشتغل"#,
        &question,
    ) {
        return None;
    }
    if matches(
        r#"\b(password|passcode)\b|كلمه السر|كلمه المرور|باسورد"#,
        &question,
    ) {
        return Some(guidance(
            r#"Open /menu → My account → Profile to change your password on the Ashbal website. If you forgot it, ask an administrator for a reset. Never send your password here."#,
            r#"افتح /menu ثم حسابي ثم الملف الشخصي لتغيير كلمة المرور على موقع أشبال. إذا نسيتها، اطلب من المسؤول إعادة تعيينها. لا ترسل كلمة المرور هنا."#,
            "Open Profile to change your password. If you forgot it, ask an administrator for a reset.",
            "افتح الملف الشخصي لتغيير كلمة المرور. إذا نسيتها، اطلب من المسؤول إعادة تعيينها.",
        ));
    }
    if matches(
        r#"\b(unlink|disconnect|unpair)\b|الغاء الربط|الغي الربط|فك الربط|افصل الحساب"#,
        &question,
    ) {
        return Some(guidance(
            r#"Send /unlink to disconnect this chat from Ashbal. Messages already delivered to Telegram may remain visible."#,
            r#"أرسل /unlink لإلغاء ربط هذه المحادثة بأشبال. قد تبقى الرسائل التي وصلت إلى تيليغرام ظاهرة."#,
            "To disconnect Ashbal in Telegram, send /unlink in your private chat.",
            "لفصل أشبال عن تيليغرام، أرسل /unlink في محادثتك الخاصة.",
        ));
    }
    if matches(
        r#"\b(language|arabic|english)\b|اللغ[ةه]|العربي[ةه]|الانجليزي[ةه]|عربي|انكليزي"#,
        &question,
    ) {
        return Some(guidance(
            r#"Send /language or use the language button to switch between Arabic and English."#,
            r#"أرسل /language أو اضغط زر اللغة للتبديل بين العربية والإنجليزية."#,
            "Use the language setting to switch between Arabic and English.",
            "استخدم إعداد اللغة للتبديل بين العربية والإنجليزية.",
        ));
    }
    if matches(r#"\b(link|connect|linking)\b|ربط|اربط"#, &question) {
        return Some(guidance(
            r#"Send /linkaccount, open Ashbal, sign in and approve the connection. Copy the eight-digit code and send it in this same private chat within five minutes. Administrators use this browser route."#,
            r#"أرسل /linkaccount وافتح أشبال، ثم سجّل الدخول ووافق على الربط. انسخ الرمز المؤلف من ثمانية أرقام وأرسله في نفس المحادثة الخاصة خلال خمس دقائق. المسؤول يستخدم الربط عبر المتصفح."#,
            "In your private Telegram chat, send /linkaccount and follow the sign-in and approval steps.",
            "أرسل /linkaccount في محادثتك الخاصة في تيليغرام واتبع خطوات تسجيل الدخول والموافقة.",
        ));
    }
    if matches(
        r#"\b(phone|number|sign in|signin|log in|login|start|account)\b|هاتف|رقم|تسجيل الدخول|سجل دخول|ادخل|حساب"#,
        &question,
    ) {
        return Some(guidance(
            "Send /sharephone and use Telegram’s Share my phone button. Students and teachers can use their verified sign-in number. If sharing your phone does not work, use /linkaccount to sign in through your browser.",
            "أرسل /sharephone واضغط زر مشاركة رقم هاتفي في تيليغرام. يمكن للطلاب والمعلمين استخدام رقم دخولهم المؤكد. إذا لم تنجح مشاركة الرقم، استخدم /linkaccount للدخول عبر المتصفح.",
            "Sign in to Ashbal with your verified phone number and password. Ask your teacher or an administrator if you need help with access.",
            "سجّل الدخول إلى أشبال برقم هاتفك المؤكّد وكلمة المرور. اسأل معلمك أو المسؤول إذا احتجت للمساعدة في الدخول.",
        ));
    }
    if matches(
        r#"\b(privacy|private|secure|data|questions|messages)\b|خصوصي|سري|بيانات|اسئلتي|رسائلي"#,
        &question,
    ) {
        return Some(shared(
            r#"The assistant uses the text of some questions to choose where to look. Leave out passwords, codes and phone numbers."#,
            r#"يستخدم المساعد نص بعض الأسئلة ليحدد أين يبحث. لا ترسل كلمات المرور أو الرموز أو أرقام الهاتف."#,
        ));
    }
    if matches(
        r#"\b(offline|internet|browser|website)\b|بدون نت|بدون انترنت|اوفلاين|متصفح|الموقع"#,
        &question,
    ) {
        return Some(shared(
            r#"Offline attendance and device settings are available on the Ashbal website in your browser. Reconnect to sync pending changes."#,
            r#"الحضور دون إنترنت وإعدادات الجهاز متاحة على موقع أشبال في المتصفح. أعد الاتصال لمزامنة التغييرات المعلّقة."#,
        ));
    }
    if matches(
        r#"\b(export|download|excel|report|reports)\b|تصدير|صدر|تحميل|نزل|اكسل|تقارير|تقرير"#,
        &question,
    ) {
        return Some(guidance(
            r#"Administrators can open /menu → Courses, choose a course and download its Excel reports. The available reports include grades, students and attendance."#,
            r#"يمكن للمسؤول فتح /menu ثم الدورات واختيار الدورة وتنزيل تقارير Excel، ومنها الدرجات والطلاب والحضور."#,
            "Administrators can open Courses, choose a course and download its Excel reports for grades, students or attendance.",
            "يمكن للمسؤول فتح الدورات واختيار دورة وتنزيل تقارير الدرجات أو الطلاب أو الحضور بصيغة Excel.",
        ));
    }
    if matches(
        r#"\b(enroll|enrol|enrollment|enrolment|membership|members)\b|تسجيل الطلاب|تسجيل طالب|انتساب|عضويه|ضم طالب"#,
        &question,
    ) {
        return Some(guidance(
            "An administrator can open /menu → Courses, choose a course and manage its members there.",
            "يمكن للمسؤول فتح /menu ثم الدورات واختيار الدورة وإدارة الطلاب المنتسبين.",
            "Administrators can manage members on the course’s Membership page.",
            "يمكن للمسؤول إدارة الطلاب في صفحة الانتساب للدورة.",
        ));
    }
    if matches(
        r#"\b(grade|grades|score|scores|exam|marks)\b|علامه|علامات|درجه|درجات|امتحان"#,
        &question,
    ) {
        return Some(guidance(
            r#"An administrator can open /menu → Courses, choose a course and record grades for its students there."#,
            r#"يمكن للمسؤول فتح /menu ثم الدورات واختيار الدورة وتسجيل علامات طلابها هناك."#,
            "Administrators can open a course and record scores on its Grades page.",
            "يمكن للمسؤول فتح الدورة وتسجيل العلامات في صفحة الدرجات.",
        ));
    }
    if matches(
        r#"\b(note|notes|correction|correct|mistake|history)\b|ملاحظه|ملاحظات|تصحيح|صحح|خطا|السجل"#,
        &question,
    ) {
        return Some(guidance(
            r#"Open /menu → Students, find the student and open their profile. There you can add a tagged note or review history and correct an entry."#,
            r#"افتح /menu ثم الطلاب، وابحث عن الطالب وافتح ملفه. هناك يمكنك إضافة ملاحظة مع وسوم، أو مراجعة السجل وتصحيح إدخال."#,
            "Open Students and select the student to add a tagged note or review and correct a history entry.",
            "افتح الطلاب واختر الطالب لإضافة ملاحظة مع وسوم أو لمراجعة إدخال في السجل وتصحيحه.",
        ));
    }
    if matches(
        r#"\b(attendance|present|absent|absence)\b|حضور|غياب|حاضر|غائب"#,
        &question,
    ) {
        return Some(guidance(
            r#"Open /menu, choose Take attendance and a course. Send a name and tap the match to save Present. Use Absent, Excused or Clear to correct it. Use Change date or Cancel when needed. Students can open My attendance to see their own record."#,
            r#"افتح /menu واختر تسجيل الحضور والدورة. أرسل اسماً واضغط النتيجة لحفظ حاضر. استخدم غائب أو معذور أو مسح للتصحيح. استخدم تغيير التاريخ أو إلغاء عند الحاجة. يستطيع الطالب فتح حضوري لرؤية سجله."#,
            "Staff can open Attendance and choose the course and date. Students can open My attendance to see their own record.",
            "يمكن للمعلم أو المسؤول فتح الحضور واختيار الدورة والتاريخ. يستطيع الطالب فتح حضوري لرؤية سجله.",
        ));
    }
    if matches(
        r#"\b(menu|help|ashbal)\b|القائم[ةه]|اشبال|مساعده"#,
        &question,
    ) {
        return Some(guidance(
            r#"Open /menu to choose a task. Ask me how to sign in, take attendance, use courses or find a feature. Use /cancel to leave an active workflow first."#,
            r#"افتح /menu واختر المهمة. فيك تسألني كيف تسجّل الدخول أو تسجّل الحضور أو تستخدم الدورات. استخدم /cancel للخروج من أي خطوة مفتوحة أولاً."#,
            "Ask me how to take attendance, use courses or find an Ashbal feature.",
            "اسألني كيف تسجّل الحضور أو تستخدم الدورات أو تصل إلى ميزة في أشبال.",
        ));
    }
    None
}
