use anyhow::Result;
use std::{future::Future, pin::Pin, sync::{Arc, OnceLock, RwLock}};

pub type GoalFuture = Pin<Box<dyn Future<Output = Result<bool>> + Send>>;
type GoalReader = Arc<dyn Fn(String) -> GoalFuture + Send + Sync>;
static GOAL_READER: OnceLock<RwLock<Option<GoalReader>>> = OnceLock::new();

// Vendored prompt data, not an installed workspace Skill.
const SKILL: &str = include_str!("../assets/analyze-confirm-develop/workflow.md");
const GOAL_MODE: &str = "This chat currently has a goal. Follow its goal execution instructions without an additional analysis-only or development-confirmation gate. Earlier analysis/confirmation workflow gates are suspended until the goal is cleared.";

/// The host supplies its real, process-local GoalStore, not renderer state or text matching.
pub fn install_goal_reader(reader: impl Fn(String) -> GoalFuture + Send + Sync + 'static) {
    *GOAL_READER.get_or_init(Default::default).write()
        .unwrap_or_else(|error| error.into_inner()) = Some(Arc::new(reader));
}

pub async fn instructions(thread: &str, enabled: bool) -> String {
    if !enabled {
        return String::new();
    }
    let thread = crate::config::runtime_parent(thread);
    let reader = GOAL_READER.get_or_init(Default::default).read()
        .unwrap_or_else(|error| error.into_inner()).clone();
    let has_goal = match reader {
        Some(read) => match read(thread).await {
            Ok(value) => value,
            // A failed goal read must not impose an interactive gate on an autonomous run.
            Err(_) => return String::new(),
        },
        None => false,
    };
    compose(has_goal)
}

fn compose(has_goal: bool) -> String {
    if has_goal {
        GOAL_MODE.to_owned()
    } else {
        format!(
            "<builtin_skill name=\"analyze-confirm-develop\">\n\
             Apply this skill to code-development requests unless the user explicitly opts out. \
             It does not apply to unrelated conversation, direct image generation, or structured internal reviews.\n\
             {SKILL}\n</builtin_skill>"
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[tokio::test]
    async fn goal_state_is_read_per_thread_on_every_request_and_clear_restores_the_skill() {
        let goals = Arc::new(RwLock::new(HashSet::<String>::new()));
        let state = Arc::clone(&goals);
        install_goal_reader(move |thread| {
            let state = Arc::clone(&state);
            Box::pin(async move { Ok(state.read().unwrap().contains(&thread)) })
        });
        assert!(instructions("first", false).await.is_empty());
        let normal = instructions("first", true).await;
        assert!(normal.contains("<builtin_skill name=\"analyze-confirm-develop\">"));
        assert!(normal.contains("## Phase 5: Obtain explicit development authorization"));
        goals.write().unwrap().insert("first".to_owned());
        assert!(!instructions("first", true).await.contains("<builtin_skill"));
        assert!(instructions("first", true).await.contains("currently has a goal"));
        assert!(instructions("first", false).await.is_empty());
        assert!(instructions("second", true).await.contains("<builtin_skill"));
        goals.write().unwrap().remove("first");
        assert_eq!(instructions("first", true).await, normal);
        install_goal_reader(|_| Box::pin(async { anyhow::bail!("Goal store unavailable") }));
        assert!(instructions("first", true).await.is_empty());
    }

    #[test]
    fn original_skill_keeps_explicit_opt_out_and_does_not_change_engineering_harnesses() {
        assert!(SKILL.contains("Respect an explicit opt-out"));
        assert!(SKILL.contains("Ask exactly one question per user-facing response"));
        assert!(!compose(true).contains(SKILL));
        for kernel in [crate::Kernel::Codex, crate::Kernel::Claude, crate::Kernel::Dsh, crate::Kernel::Agy, crate::Kernel::Custom] {
            assert!(crate::kernels::schemas(kernel).iter().any(|tool| tool["name"] == "imagegen"));
        }
    }
}
