$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$taskIconRoot = Join-Path (Split-Path -Parent $PSScriptRoot) 'desktop\assets'
$taskSizes = @(16,20,24,32,40,48,64,128,256)
$taskImages = [System.Collections.Generic.List[byte[]]]::new()
foreach ($taskSize in $taskSizes) {
    $taskBitmap = [System.Drawing.Bitmap]::new(1024,1024)
    $taskGraphics = [System.Drawing.Graphics]::FromImage($taskBitmap)
    $taskGraphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $taskGraphics.ScaleTransform(4,4)
    $taskBackground = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $taskBackground.AddArc(8,8,104,104,180,90)
    $taskBackground.AddArc(144,8,104,104,270,90)
    $taskBackground.AddArc(144,144,104,104,0,90)
    $taskBackground.AddArc(8,144,104,104,90,90)
    $taskBackground.CloseFigure()
    $taskBrush = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml('#102a43'))
    $taskGraphics.FillPath($taskBrush,$taskBackground)
    $taskWhite = [System.Drawing.Pen]::new([System.Drawing.ColorTranslator]::FromHtml('#f5fbff'),15)
    $taskWhite.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $taskGraphics.DrawLines($taskWhite,[System.Drawing.PointF[]]@([System.Drawing.PointF]::new(40,177),[System.Drawing.PointF]::new(83,76),[System.Drawing.PointF]::new(126,177)))
    $taskGraphics.DrawLine($taskWhite,59,134,107,134)
    $taskAccent = [System.Drawing.Pen]::new([System.Drawing.ColorTranslator]::FromHtml('#31d8bc'),15)
    $taskGraphics.DrawLine($taskAccent,145,78,212,177)
    $taskGraphics.DrawLine($taskAccent,212,78,145,177)
    $taskSized = [System.Drawing.Bitmap]::new($taskSize,$taskSize)
    $taskResize = [System.Drawing.Graphics]::FromImage($taskSized)
    $taskResize.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $taskResize.DrawImage($taskBitmap,0,0,$taskSize,$taskSize)
    $taskStream = [System.IO.MemoryStream]::new()
    $taskSized.Save($taskStream,[System.Drawing.Imaging.ImageFormat]::Png)
    $taskImages.Add($taskStream.ToArray())
    if ($taskSize -eq 256) { $taskSized.Save((Join-Path $taskIconRoot 'axhub.png'),[System.Drawing.Imaging.ImageFormat]::Png) }
    $taskStream.Dispose(); $taskResize.Dispose(); $taskSized.Dispose()
    $taskAccent.Dispose(); $taskWhite.Dispose(); $taskBrush.Dispose(); $taskBackground.Dispose(); $taskGraphics.Dispose(); $taskBitmap.Dispose()
}
$taskFile = [System.IO.File]::Create((Join-Path $taskIconRoot 'axhub.ico'))
$taskWriter = [System.IO.BinaryWriter]::new($taskFile)
try {
    $taskWriter.Write([uint16]0); $taskWriter.Write([uint16]1); $taskWriter.Write([uint16]$taskSizes.Count)
    $taskOffset = 6 + 16 * $taskSizes.Count
    for ($taskIndex = 0; $taskIndex -lt $taskSizes.Count; $taskIndex++) {
        $taskDimension = if ($taskSizes[$taskIndex] -eq 256) { 0 } else { $taskSizes[$taskIndex] }
        $taskWriter.Write([byte]$taskDimension); $taskWriter.Write([byte]$taskDimension)
        $taskWriter.Write([byte]0); $taskWriter.Write([byte]0)
        $taskWriter.Write([uint16]1); $taskWriter.Write([uint16]32)
        $taskWriter.Write([uint32]$taskImages[$taskIndex].Length); $taskWriter.Write([uint32]$taskOffset)
        $taskOffset += $taskImages[$taskIndex].Length
    }
    foreach ($taskImage in $taskImages) { $taskWriter.Write($taskImage) }
} finally { $taskWriter.Dispose(); $taskFile.Dispose() }
