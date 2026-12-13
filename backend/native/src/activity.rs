use std::future::Future;
use std::time::Duration;

tokio::task_local! { static CURRENT: Activity; }

struct Activity {
    client: reqwest::Client,
    endpoint: reqwest::Url,
    credential: String,
    thread: String,
    id: String,
    kind: &'static str,
    provider: String,
    model: String,
}

impl Activity {
    fn new(thread: &str, kind: &'static str, provider: &str, model: &str) -> Option<Self> {
        let (base, credential) = crate::config::control_route()?;
        Some(Self {
            client: reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_millis(500))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .ok()?,
            endpoint: reqwest::Url::parse(&format!("{}/activity", base.trim_end_matches('/')))
                .ok()?,
            credential,
            thread: thread.to_owned(),
            id: format!("ax-{}", uuid::Uuid::new_v4().simple()),
            kind,
            provider: provider.to_owned(),
            model: model.to_owned(),
        })
    }

    fn request(&self, phase: &str) -> reqwest::RequestBuilder {
        self.client
            .get(self.endpoint.clone())
            .bearer_auth(&self.credential)
            .query(&[
                ("threadId", self.thread.as_str()),
                ("id", self.id.as_str()),
                ("kind", self.kind),
                ("phase", phase),
                ("provider", self.provider.as_str()),
                ("model", self.model.as_str()),
            ])
    }
}

pub async fn track<T>(
    thread: &str,
    kind: &'static str,
    provider: &str,
    model: &str,
    work: impl Future<Output = T>,
) -> T {
    let Some(activity) = Activity::new(thread, kind, provider, model) else {
        return work.await;
    };
    let _ = activity.request("start").send().await;
    CURRENT
        .scope(activity, async {
            let result = work.await;
            report("end").await;
            result
        })
        .await
}

pub async fn report(phase: &str) {
    if let Ok(request) = CURRENT.try_with(|a| a.request(phase)) {
        let _ = request.send().await;
    }
}
