param([string]$Fixture)
$ErrorActionPreference='Stop'
. "$PSScriptRoot\..\..\..\bin\desktop-review.ps1"
$f=Get-Content -LiteralPath $Fixture -Raw -Encoding UTF8 | ConvertFrom-Json
function Assert-Rejected([scriptblock]$Action) {
    try { & $Action | Out-Null } catch { return }
    throw 'Unsafe input accepted'
}
$rows=@(Get-ReviewRows $f.list 'oc_demo')
if($rows.Count -ne 1 -or $rows[0].Id -cne $f.id){throw 'Rows'}
$view=Read-ReviewDetail $f.detail 'oc_demo' $f.id $f.now
if($view.Count -ne 2 -or $view.Body -notmatch '000000000000' -or $view.Body.Contains($f.cmd)){throw 'Body'}
$next=Read-ReviewDetail ($f.detail.Replace($f.cmd, $f.cmd.Replace('2000000300000-', '2000000300100-'))) 'oc_demo' $f.id ($f.now+100)
if((Get-ReviewedCommand $view $next ($f.now+100)) -cne $f.cmd.Replace('2000000300000-', '2000000300100-')){throw 'Copy'}
Assert-Rejected { Read-ReviewDetail $f.detail 'oc_other' $f.id $f.now }
Assert-Rejected { Read-ReviewDetail $f.detail 'oc_demo' 'ffffffffffff' $f.now }
Assert-Rejected { Read-ReviewDetail $f.detail 'oc_demo' $f.id ($f.now+300000) }
Assert-Rejected { Read-ReviewDetail ($f.detail.Replace('--- 2/2 ---','--- 1/2 ---')) 'oc_demo' $f.id $f.now }
Assert-Rejected { Read-ReviewDetail ($f.detail.Replace($f.cmd,'')) 'oc_demo' $f.id $f.now }
Assert-Rejected { Read-ReviewDetail ($f.detail + [char]10 + $f.cmd) 'oc_demo' $f.id $f.now }
Assert-Rejected { Get-ReviewedCommand $view $next ($f.now+300100) }
foreach($key in 'Body','Id','Target','Turn','Count'){
    $bad=$next.psobject.Copy()
    $bad.$key='changed'
    Assert-Rejected { Get-ReviewedCommand $view $bad ($f.now+100) }
}
$ChatId='oc_demo'
$script:copied=''
function Copy-ReviewCommand([string]$Command){$script:copied=$Command}
$script:expires=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+280000
$script:proof=$f.cmd.Replace('2000000300000-',"$script:expires-")
$script:detail=$f.detail.Replace($f.cmd,$script:proof)
function Invoke-ReviewPreview([string]$Id,[switch]$RequestCard){
    if(!$Id){return $f.list}
    if($Id -cne $f.id){throw 'Bad selection'}
    if($RequestCard){$script:cardRequests++;return 'posted'}
    return $script:detail
}
$window=New-ReviewForm
try{
    $ui=$window.Tag
    Update-ReviewWindow $ui 'list'
    if(!$ui.Copy.Enabled -or !$ui.Content.Text.Contains($view.Body) -or $script:copied){throw 'Initial review'}
    Update-ReviewWindow $ui 'copy'
    if($script:copied -cne $script:proof){throw 'Wrong clipboard value'}
    $script:copied=''
    $script:detail=$script:detail.Replace('000000000000 ','bad ')
    Update-ReviewWindow $ui 'copy'
    if($script:copied -or $ui.Copy.Enabled){throw 'Stale copy'}
    $cardEnabled=$true
    $script:cardRequests=0
    Update-ReviewWindow $ui 'list'
    if($script:cardRequests -or !$ui.Copy.Enabled){throw 'Unrequested card'}
    Update-ReviewWindow $ui 'copy'
    if($script:cardRequests -ne 1 -or $script:copied -or $ui.Copy.Enabled){throw 'Card should bypass clipboard'}
}finally{$window.Dispose()}
'OK'
