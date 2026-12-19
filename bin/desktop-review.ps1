[CmdletBinding()]
param([string]$ConfigFile,[string]$ChatId,[string]$PreviewRoot=$PSScriptRoot,[string]$NodeExe='node.exe')

# Companion to the read-only preview CLI. Never parse a command out of article text.
function Get-ReviewHeader([string[]]$Lines,[string]$Chat) {
    if($Chat -cnotmatch '^oc_[a-zA-Z0-9]+$' -or $Lines.Count -lt 5 -or
       $Lines[0] -cne '本地预览，来源未证实，自动外发关闭。' -or
       $Lines[1] -cnotmatch '^项目 .+  对话 .+$' -or
       $Lines[2] -cnotmatch ('^目标群 .+ \('+$Chat+'\)$') -or
       $Lines[3] -cnotmatch '^起点 ' -or $Lines[4] -cnotmatch '^排除和待核对 '){throw 'Unexpected preview target'}
    return $Lines[2]
}
function Get-ReviewRows([string]$Text,[string]$Chat){
    $lines=$Text.TrimEnd([char]13,[char]10) -split '\r?\n'
    $null=Get-ReviewHeader $lines $Chat
    for($k=5;$k -lt $lines.Count;$k++){
        if($lines[$k] -cnotmatch '^([a-f0-9]{12})  ([0-9T:.Z-]+)  (待预览|已有投递记录)$'){throw 'Unexpected row'}
        if($Matches[3] -eq '待预览'){
            $local=[datetimeoffset]::Parse($Matches[2]).LocalDateTime.ToString('yyyy-MM-dd HH:mm:ss')
            [pscustomobject]@{Id=$Matches[1];Label=$local+'    ·    '+$Matches[1]}
        }
    }
}
function Read-ReviewDetail([string]$Text,[string]$Chat,[string]$Id,[long]$Now){
    $lines=$Text.TrimEnd([char]13,[char]10) -split '\r?\n'
    $target=Get-ReviewHeader $lines $Chat
    if($Id -cnotmatch '^[0-9a-f]{12}$' -or $lines.Count -lt 12 -or
        $lines[5] -cnotmatch '^原生轮次 [A-Za-z0-9_-]+$' -or $lines[6] -cnotmatch '^请核对以下全文' -or
        $lines[-3] -cne '--- 预览结束 ---' -or $lines[-2] -cnotmatch '^仅在确认分享时，' -or
        $lines[-1] -cnotmatch ('^/sync share '+$Id+' ([0-9]{13})-[a-f0-9]{24}$')){throw 'No manual command'}
    $expires=[long]$Matches[1]
    if($expires -le $Now -or $expires -gt $Now+300000){throw 'Invalid validity period'}
    $count=0
    $expected=0
    $hasText=$false
    for($k=7;$k -lt $lines.Count-3;$k++){
        if($lines[$k] -cmatch '^--- ([1-9][0-9]?)/([1-9][0-9]?) ---$'){
            if(!$count){$expected=[int]$Matches[2]}elseif(!$hasText){throw 'Empty part'}
            $count++
            if($count -ne [int]$Matches[1] -or $expected -ne [int]$Matches[2] -or $expected -gt 64){throw 'Part order'}
            $hasText=$false
        }elseif($count -and $lines[$k].StartsWith('│ ')){$hasText=$true}
        else{throw 'Unexpected preview text'}
    }
    if(!$hasText -or $expected -ne $count){throw 'Incomplete preview'}
    [pscustomobject]@{Id=$Id;Target=$target;Origin=$lines[1];Turn=$lines[5];Baseline=$lines[3];Count=$count
        Body=$lines[7..($lines.Count-4)] -join [Environment]::NewLine; Command=$lines[-1];Expires=$expires}
}
function Get-ReviewedCommand($Seen,$Fresh,[long]$Now){
    if(!$Seen -or !$Fresh -or $Fresh.Expires -le $Now -or $Fresh.Expires -gt $Now+300000){throw 'Expired'}
    foreach($key in 'Id','Target','Origin','Turn','Baseline','Count','Body'){
        if(![string]::Equals([string]$Seen.$key,[string]$Fresh.$key,[StringComparison]::Ordinal)){throw 'Review changed'}
    }
    return $Fresh.Command
}
function Invoke-ReviewPreview([string]$Id,[switch]$RequestCard){
    if($Id -and $Id -cnotmatch '^[0-9a-f]{12}$'){throw 'Bad id'}
    $start=New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName=$nodePath
    $entry=$previewPath
    if($RequestCard){
        if(!$Id -or !$cardEnabled){throw 'Card disabled'}
        $entry=$cardPath
    }
    $start.Arguments='"'+$entry+'" "'+$configPath+'" '+$ChatId
    if($Id){$start.Arguments+=' '+$Id}
    $start.UseShellExecute=$false
    $start.CreateNoWindow=$true
    $start.RedirectStandardOutput=$true
    $start.RedirectStandardError=$true
    $start.StandardOutputEncoding=[Text.Encoding]::UTF8
    $child=[Diagnostics.Process]::Start($start)
    try{
        $data=$child.StandardOutput.ReadToEndAsync()
        $err=$child.StandardError.ReadToEndAsync()
        $timeout=if($RequestCard){90000}else{25000}
        if(!$child.WaitForExit($timeout)){$child.Kill();throw 'Preview timeout'}
        if($child.ExitCode -ne 0){throw 'Preview unavailable'}
        return $data.GetAwaiter().GetResult()
    }finally{$child.Dispose()}
}
function Read-SelectedReview([string]$Id){
    $text=Invoke-ReviewPreview $Id
    Read-ReviewDetail $text $ChatId $Id ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
}
function New-ReviewForm {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [Windows.Forms.Application]::EnableVisualStyles()
    $form=New-Object Windows.Forms.Form
    $form.Text='QIU Bridge   /   手动分享'
    $form.StartPosition='CenterScreen'
    $form.AutoScaleMode='Dpi'
    $form.ClientSize=New-Object Drawing.Size(854,690)
    $form.MinimumSize=New-Object Drawing.Size(780,540)
    $form.BackColor=[Drawing.Color]::FromArgb(245,248,250)
    $form.ForeColor=[Drawing.Color]::FromArgb(21,46,58)
    $form.Font=New-Object Drawing.Font('Microsoft YaHei UI',10)
    function Add-ReviewControl($Kind,$X,$Y,$Width,$Height,$Caption,$Anchor){
        $item=New-Object ('Windows.Forms.'+$Kind)
        $item.SetBounds($X,$Y,$Width,$Height)
        $item.Text=$Caption
        $item.Anchor=$Anchor
        if($Kind -eq 'Label'){$item.UseMnemonic=$false;$item.AutoEllipsis=$true}
        $form.Controls.Add($item)
        return $item
    }
    $target=Add-ReviewControl Label 24 18 806 32 '核对目标群及全文' 'Top,Left,Right'
    $target.Font=New-Object Drawing.Font('Microsoft YaHei UI',12,[Drawing.FontStyle]::Bold)
    $list=Add-ReviewControl ComboBox 24 59 482 36 '' 'Top,Left,Right'
    $list.DropDownStyle='DropDownList'
    $list.DisplayMember='Label'
    $refresh=Add-ReviewControl Button 518 56 112 34 '刷新列表' 'Top,Right'
    $info=Add-ReviewControl Label 646 63 185 30 '' 'Top,Right'
    $content=Add-ReviewControl TextBox 24 105 806 420 '' 'Top,Bottom,Left,Right'
    $content.Multiline=$true
    $content.Height=420
    $content.ReadOnly=$true
    $content.ScrollBars='Vertical'
    $content.BackColor=[Drawing.Color]::White
    $content.MaxLength=0
    $content.ShortcutsEnabled=$true
    $hint=Add-ReviewControl Label 24 542 806 30 '本地预览，来源未证实。请核对群、对话和全文。复制不会发送消息。' 'Bottom,Left,Right'
    $status=Add-ReviewControl Label 24 582 565 86 '' 'Bottom,Left,Right'
    $copy=Add-ReviewControl Button 604 582 226 54 '复制整篇分享指令' 'Bottom,Right'
    if($cardEnabled){
        $copy.Text='发送确认卡'
        $hint.Text='请核对目标群和全文。卡片只显示编号、时间和段数，点击飞书里的“确认分享”才发送正文。'
    }
    $copy.FlatStyle='Flat'
    $copy.BackColor=[Drawing.Color]::FromArgb(6,104,98)
    $copy.ForeColor=[Drawing.Color]::White
    $copy.Enabled=$false
    $controls=@{Window=$form;Target=$target;List=$list;Info=$info;Content=$content;Status=$status;Copy=$copy;Refresh=$refresh}
    $form.Tag=$controls
    $refresh.Add_Click({param($sender,$eventArgs) Update-ReviewWindow $sender.FindForm().Tag 'list'})
    $list.Add_SelectedIndexChanged({param($sender,$eventArgs)
        if($sender.SelectedIndex -ge 0){Update-ReviewWindow $sender.FindForm().Tag 'detail'}
    })
    $copy.Add_Click({param($sender,$eventArgs) Update-ReviewWindow $sender.FindForm().Tag 'copy'})
    $form.Add_Shown({param($sender,$eventArgs) Update-ReviewWindow $sender.Tag 'list'})
    return $form
}
function Copy-ReviewCommand([string]$Command){
    [Windows.Forms.Clipboard]::SetText($Command)
}
function Update-ReviewWindow($Ui,[string]$Action){
    $Ui.Window.UseWaitCursor=$true
    $Ui.Copy.Enabled=$false
    $Ui.Status.Text='正在核对本地预览…'
    $Ui.Status.Refresh()
    try{
        if($Action -ne 'copy'){
            $Ui.Content.Clear()
            $Ui.Info.Text=''
            $Ui.Copy.Tag=$null
        }
        if($Action -eq 'list'){
            $Ui.List.Items.Clear()
            $Ui.Target.Text='核对目标群及全文'
            $text=Invoke-ReviewPreview
            $rows=@(Get-ReviewRows $text $ChatId)
            $Ui.Target.Text=Get-ReviewHeader ($text -split '\r?\n') $ChatId
            foreach($row in $rows){$null=$Ui.List.Items.Add($row)}
            if(!$rows.Count){$Ui.Status.Text='没有可分享的新答复。桌面生成完毕后，请刷新列表。'}
            elseif($rows.Count -eq 1){$Ui.List.SelectedIndex=0}
            else{$Ui.Status.Text='请选择要分享的答复。已有投递记录的答复不会列出。'}
            return
        }
        $view=Read-SelectedReview $Ui.List.SelectedItem.Id
        if($Action -eq 'detail'){
            $Ui.Target.Text=$view.Target
            $Ui.Info.Text='共 '+$view.Count+' 段 · 一次确认'
            $Ui.Content.Text=$view.Origin+[Environment]::NewLine+$view.Turn+[Environment]::NewLine+[Environment]::NewLine+$view.Body
            $Ui.Content.Select(0,0)
            $Ui.Status.Text=if($cardEnabled){'核对后发送确认卡，再去飞书点击一次即可分享整篇。'}else{'核对后点击复制，再到目标群从 @ 菜单选中机器人，粘贴并发送一次。'}
            $Ui.Copy.Tag=$view
            $Ui.Copy.Enabled=$true
        }elseif($Action -eq 'copy'){
            $command=Get-ReviewedCommand $Ui.Copy.Tag $view ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
            if($cardEnabled){
                $Ui.Status.Text='正在向目标群发送确认卡，请稍候…'
                $Ui.Status.Refresh()
                $null=Invoke-ReviewPreview $view.Id -RequestCard
                $Ui.Status.Text='卡片已送达，正文尚未发送。请到飞书点击“确认分享”或“取消”。'
                $Ui.Copy.Tag=$null
                return
            }
            Copy-ReviewCommand $command
            $until=[DateTimeOffset]::FromUnixTimeMilliseconds($view.Expires).LocalDateTime.ToString('HH:mm:ss')
            $Ui.Status.Text='指令已复制，尚未发送。请在 '+$until+' 前在目标群 @机器人，粘贴发送一次。过期未发可重新复制。'
            $Ui.Copy.Enabled=$true
        }
    }catch{
        $Ui.Copy.Tag=$null
        $Ui.Content.Clear()
        $Ui.Info.Text=''
        $Ui.Status.Text='无法核对或复制。请勿使用旧指令。刷新后重新核对，已投递的答复请先查回执。'
        if($cardEnabled){$Ui.Status.Text='未能确认新卡片。请先查看群里是否已有卡片，再刷新列表核对。'}
    }finally{$Ui.Window.UseWaitCursor=$false}
}
if($MyInvocation.InvocationName -eq '.'){return}
$ErrorActionPreference='Stop'
if($ChatId -cnotmatch '^oc_[a-zA-Z0-9]+$' -or !$ConfigFile -or [threading.thread]::CurrentThread.ApartmentState -ne 'STA'){throw 'Use -STA, -ConfigFile and -ChatId'}
$nodePath=(Get-Command -Name $NodeExe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$previewPath=(Get-Item -LiteralPath (Join-Path $PreviewRoot 'lark-chatgpt-preview.mjs')).FullName
$configPath=(Get-Item -LiteralPath $ConfigFile).FullName
$profiles=(Get-Content -LiteralPath $configPath -Raw -Encoding UTF8|ConvertFrom-Json).experience.bindings
$cardEnabled=@($profiles|Where-Object {$_.chatId -ceq $ChatId -and $_.desktopSync -ceq 'manual' -and $_.shareCard -eq $true}).Count -eq 1
if($cardEnabled){$cardPath=(Get-Item -LiteralPath (Join-Path $PreviewRoot 'lark-chatgpt-share-card.mjs')).FullName}
$window=New-ReviewForm
try{$null=$window.ShowDialog()}finally{$window.Dispose()}
