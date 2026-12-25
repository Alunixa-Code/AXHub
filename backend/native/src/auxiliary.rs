use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const TASKS: &[&str] = &[
    "compaction", "title", "review", "guardian", "subagent", "memory_extraction",
    "memory_consolidation", "transcription", "prediction", "other",
];

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ModelPolicy {
    pub enabled: bool,
    pub model_id: String,
}
pub type ModelPolicies = BTreeMap<String, ModelPolicy>;

tokio::task_local! { static TASK: String; }

pub fn current() -> String {
    TASK.try_with(Clone::clone).unwrap_or_default()
}
pub async fn scope<T>(task: &str, future: impl std::future::Future<Output = T>) -> T {
    TASK.scope(task.to_owned(), future).await
}

/// Private desktop metadata worker. All routing is resolved by the owned store;
/// credentials travel through stdin, never arguments or user-visible logs.
pub async fn run_cli() -> anyhow::Result<()> {
    use std::io::Read;
    let mut bytes=Vec::new();
    std::io::stdin().take(16*1024*1024+1).read_to_end(&mut bytes)?;
    anyhow::ensure!(bytes.len()<=16*1024*1024,"Auxiliary input is too large");
    let request:crate::NativeRequest=serde_json::from_slice(&bytes)?;
    let (tx,mut rx)=tokio::sync::mpsc::channel(32);
    let worker=tokio::spawn(async move {crate::protocols::stream(request,tx).await});
    let mut text=String::new();
    while let Some(event)=rx.recv().await {
        match event? {
            crate::NativeEvent::Text(delta)=>text.push_str(&delta),
            _=>{}
        }
    }
    worker.await?;
    println!("{}",serde_json::json!({"text":text}));
    Ok(())
}
