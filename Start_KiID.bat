@echo off
chcp 65001 >nul

echo Dang khoi dong KiID Server (Cong 5066 - Phan loai cau hoi & Gan KCT)...
cd /d "E:\Download\VDII\KiID"
start "KiID Server" python server.py
timeout /t 1 >nul

echo Dang mo 1 cua so Chrome duy nhat: Sheet + LotusLMS + 3 Gemini (hay bam icon Extension KiID Bridge de ghim Side Panel)...
start chrome --new-window --disable-background-timer-throttling --disable-renderer-backgrounding --window-position=20,20 --window-size=1400,860 --profile-directory="Profile 5" ^
 "https://docs.google.com/spreadsheets/d/1amVdj270BHPF0oY6euzRD07XkPe20BIjf-W2MWmG8Zw/edit?gid=1072453046#gid=1072453046" ^
 "https://aeglobal.lotuslms.com/admin/content-manager/folder/690173da0de3cd4f2808c80e" ^
 "https://gemini.google.com/app?hl=vi" ^
 "https://gemini.google.com/app?hl=vi" ^
 "https://gemini.google.com/app?hl=vi"

exit
