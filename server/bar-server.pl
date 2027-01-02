#!/usr/bin/env perl
# Runs a private Beyond All Reason server. Start it with start-server.bat or start-server.sh, which
# install what it needs.
#
#   bar-server.pl                    set up what is missing, then run
#   bar-server.pl --setup            set up what is missing and stop
#   bar-server.pl --links            show the links again
#   bar-server.pl --owner <name>     your player name, instead of asking for it
#   bar-server.pl --data <folder>    where settings, maps and the game go, instead of next to this file

use v5.34;
use warnings;
use feature 'signatures';
no warnings 'experimental::signatures';

use Cwd 'abs_path';
use File::Basename 'dirname';
use File::Path 'make_path';
use File::Spec::Functions 'catfile';
use Getopt::Long;
use HTTP::Tiny;
use IO::Socket::INET;
use Socket qw(inet_aton inet_ntoa);
my $ROOT;
BEGIN { $ROOT = abs_path(dirname(__FILE__)) }
use lib catfile($ROOT, 'lib');
use BarServer::Launcher;
use BarServer::Maps;
use BarServer::Settings qw(DOWNLOAD_PORT load_settings save_settings create_settings is_player_name);
use BarServer::Spads;

use constant {
    JOIN_PAGE => 'https://leopck.github.io/beyond-all-reason-map-generator/join.html',
    ADDRESS_SERVICE => 'https://api.ipify.org',
    CHECK_INTERVAL_S => 20,
    # While SPADS starts or updates itself it is gone for a few minutes, longer on slow disks.
    PATIENCE_S => 420,
};

$| = 1;
GetOptions(\my %options, 'setup', 'links', 'owner=s', 'data=s') or exit 2;
my $DATA = abs_path($options{data} // $ROOT) // die "cannot open $options{data}: $!\n";
my $settings_file = catfile($DATA, 'settings.conf');
chdir $DATA or die "cannot open $DATA: $!\n";

sub ask_owner() {
    while (1) {
        print "\nYour player name in the game (2 to 20 letters, digits or _): ";
        my $name = <STDIN> // die "no player name given; use --owner <name>\n";
        $name =~ s/^\s+|\s+$//g;
        return $name if is_player_name($name);
        say 'Please use only letters, digits and _.';
    }
}

sub open_settings() {
    my $settings = load_settings($settings_file);
    return $settings if $settings;
    my $owner = $options{owner} // ask_owner();
    die "the player name needs 2 to 20 letters, digits or _\n" unless is_player_name($owner);
    $settings = create_settings($owner);
    save_settings($settings_file, $settings);
    return $settings;
}

sub public_address($settings) {
    return $settings->{address} if length $settings->{address};
    my $answer = HTTP::Tiny->new(timeout => 10)->get(ADDRESS_SERVICE);
    return $answer->{success} && $answer->{content} =~ /^(\d{1,3}(?:\.\d{1,3}){3})$/ ? $1 : undef;
}

sub resolve($address) {
    my $packed = defined $address ? inet_aton($address) : undef;
    return defined $packed ? inet_ntoa($packed) : undef;
}

# The address in the local network. Connecting a UDP socket sends nothing, it only chooses the network card.
sub local_address() {
    my $socket = IO::Socket::INET->new(Proto => 'udp', PeerAddr => '192.0.2.1', PeerPort => 9) // return undef;
    return $socket->sockhost;
}

sub join_link($settings, $address) { return JOIN_PAGE . "#server=$address&key=$settings->{friends_key}" }

sub print_links($settings) {
    my ($public, $local) = (public_address($settings), local_address());
    say "\n" . '=' x 78;
    say 'Send this link to your friends:';
    say '  ' . join_link($settings, $public) if $public;
    if (defined $local && $local ne ($public // '')) {
        say 'For players in the same house or network:';
        say '  ' . join_link($settings, $local);
    }
    say "\nAdd and choose maps here, and keep this link to yourself:";
    say '  http://' . ($local // $public // 'localhost') . ':' . DOWNLOAD_PORT . "/upload#$settings->{upload_key}";
    say '  http://' . $public . ':' . DOWNLOAD_PORT . "/upload#$settings->{upload_key}" if $public && $public ne ($local // '');
    say '=' x 78 . "\n";
    return;
}

sub keep_running($spads) {
    die "another program uses port 8200; is the server running already?\n" if $spads->is_running;
    say 'Starting the game server.';
    $spads->start;
    my $last_seen = time;
    return AnyEvent->timer(after => CHECK_INTERVAL_S, interval => CHECK_INTERVAL_S, cb => sub {
        if ($spads->is_running) { $last_seen = time }
        elsif (time - $last_seen > PATIENCE_S) {
            say 'The game server has stopped. Starting it again.';
            $spads->start;
            $last_seen = time;
        }
    });
}

# Maps can also be copied into the folder without the upload page.
sub watch_maps($maps) {
    my $update = sub { eval { $maps->publish; 1 } or warn "the maps cannot be read: $@" };
    $update->();
    return AnyEvent->timer(after => CHECK_INTERVAL_S, interval => CHECK_INTERVAL_S, cb => $update);
}

my $settings = open_settings();
if ($options{links}) {
    print_links($settings);
    exit 0;
}
make_path(catfile($DATA, 'maps'));
my $launcher = BarServer::Launcher->new(copy => catfile($DATA, 'official-launcher.json'));
my $spads = BarServer::Spads->new(root => $DATA, plugins => catfile($ROOT, 'plugins'));
unless ($spads->is_installed) {
    say 'Downloading the game server and the game. This takes a while and about 3 GB of disk space.';
    $spads->install($settings);
    $spads->replace_bundled_maps($launcher->search_url);
}
$spads->configure($settings, resolve(public_address($settings)));
exit 0 if $options{setup};

require AnyEvent;
require BarServer::Downloads;
my $maps = BarServer::Maps->new(folder => catfile($DATA, 'maps'), seven_zip => $spads->seven_zip, maps_file => $spads->maps_file);
my $downloads = BarServer::Downloads->new(
    maps => $maps, launcher => $launcher, upload_key => $settings->{upload_key}, upload_folder => $DATA,
    on_upload => sub ($map) { say "New map: $map->{name}" },
);
$downloads->start;
my @watches = (watch_maps($maps), keep_running($spads));
print_links($settings);
AnyEvent->condvar->recv;
