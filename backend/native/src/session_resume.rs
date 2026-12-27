use serde_json::Value;

/// Desktop roots may address other roots in the same local thread store.
/// A child must continue through its owning agent tree's authorization path.
pub fn independent_roots(caller: &str, caller_session: &str, target: &str, target_session: &str) -> bool {
    !caller.is_empty()
        && !target.is_empty()
        && caller == caller_session
        && target == target_session
        && caller != target
}

/// Never borrow model or permission settings from an inherited foreign checkpoint.
pub fn owned_settings<'a>(thread: &str, history: &'a [Value]) -> Option<&'a Value> {
    let mut crossed_foreign = false;
    let mut latest_legacy = None;
    for item in history.iter().rev() {
        if item["type"] != "event_msg" || item["payload"]["type"] != "thread_settings_applied" {
            continue;
        }
        match item["payload"]["thread_id"].as_str() {
            Some(owner) if owner == thread => return latest_legacy.or(Some(&item["payload"]["thread_settings"])),
            Some(_) => { crossed_foreign = true; latest_legacy = None; }
            None if !crossed_foreign && latest_legacy.is_none() => {
                latest_legacy = Some(&item["payload"]["thread_settings"]);
            }
            None => {}
        }
    }
    if crossed_foreign { None } else { latest_legacy }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_independent_roots_cross_session_boundaries() {
        assert!(independent_roots("a", "a", "b", "b"));
        for ids in [("child", "a", "b", "b"), ("a", "a", "child", "b"), ("a", "a", "a", "a"), ("", "", "b", "b")] {
            assert!(!independent_roots(ids.0, ids.1, ids.2, ids.3));
        }
    }

    #[test]
    fn resume_keeps_target_model_effort_and_approval_reviewer() {
        let entry = |owner, model, reviewer| json!({"type":"event_msg","payload":{
            "type":"thread_settings_applied","thread_id":owner,"thread_settings":{
                "model":model,"reasoning_effort":"high","approval_policy":"on-request",
                "approvals_reviewer":reviewer}}});
        let history = [entry(Some("target"), "target-model", "auto_review"),
            entry(Some("source"), "source-model", "user"), entry(None, "inherited", "user")];
        let settings = owned_settings("target", &history).unwrap();
        assert_eq!(settings["model"], "target-model");
        assert_eq!(settings["reasoning_effort"], "high");
        assert_eq!(settings["approvals_reviewer"], "auto_review");
        assert!(owned_settings("missing", &history).is_none());
        let legacy = [entry(None, "legacy", "user")];
        assert_eq!(owned_settings("target", &legacy).unwrap()["model"], "legacy");
    }
}
