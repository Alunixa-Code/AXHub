use anyhow::{Result,bail};

pub async fn transcribe(thread:&str,model:&str,mime:&str,bytes:&[u8])->Result<String> {
    if bytes.is_empty()||bytes.len()>25_000_000 {bail!("Invalid audio size");}
    let route=crate::auxiliary::scope("transcription",crate::config::resolve(thread,model)).await?;
    let base=route.provider.base_url.trim_end_matches('/');
    let url=format!("{base}/audio/transcriptions");
    crate::config::validate_endpoint(&url)?;
    let parsed=reqwest::Url::parse(&url)?;
    if parsed.host_str()==Some("chatgpt.com")||parsed.path().contains("/backend-api/") {bail!("Configure a transcription provider");}
    let extension=match mime.split(';').next().unwrap_or("") {
        "audio/webm"=>"webm","audio/wav"=>"wav","audio/mpeg"=>"mp3","audio/mp4"=>"m4a","audio/ogg"=>"ogg",
        _=>bail!("Unsupported audio format"),
    };
    let part=reqwest::multipart::Part::bytes(bytes.to_vec()).file_name(format!("recording.{extension}"))
        .mime_str(mime)?;
    let form=reqwest::multipart::Form::new().text("model",route.model.model)
        .text("response_format","json").part("file",part);
    let client=reqwest::Client::builder().redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(120)).build()?;
    let mut request=client.post(url);
    for (name,value) in route.provider.headers {
        if !["content-type","content-length","host"].contains(&name.to_ascii_lowercase().as_str()){
            request=request.header(name,value);
        }
    }
    if !route.api_key.is_empty(){request=request.bearer_auth(route.api_key);}
    let response=request.multipart(form).send().await?;
    if !response.status().is_success(){bail!("Transcription failed; check the provider and model");}
    let mut response=response;
    let mut output=Vec::new();
    while let Some(chunk)=response.chunk().await? {
        if output.len()+chunk.len()>1024*1024 {bail!("Transcription response too large");}
        output.extend_from_slice(&chunk);
    }
    let value:serde_json::Value=serde_json::from_slice(&output)?;
    value["text"].as_str().map(str::to_owned).ok_or_else(||anyhow::anyhow!("Transcription returned no text"))
}
