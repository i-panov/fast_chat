# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# react-native-reanimated
-keep class com.swmansion.reanimated.** { *; }
-keep class com.facebook.react.turbomodule.** { *; }

# WorkManager/Room: WorkDatabase_Impl is instantiated reflectively via its
# no-arg constructor (RoomDatabase.Builder). Without these rules R8 strips
# the constructor and the app crashes at startup in InitializationProvider.
# NOTE: `expo prebuild --clean` regenerates this file and drops these rules;
# re-add them after every clean prebuild.
-keep class androidx.work.impl.WorkDatabase_Impl { public <init>(); }
-keep class androidx.work.** { *; }
-keep class androidx.room.** { *; }
-keepclassmembers class androidx.work.impl.WorkDatabase_Impl { *; }

# Add any project specific keep options here:
